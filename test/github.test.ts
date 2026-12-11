import { describe, expect, it } from "vitest";
import { GitHubInstrument } from "../src/instruments/github.js";
import type { ToolContext } from "../src/instruments/types.js";

/** A tiny in-memory GitHub: one repo, branches as file maps. */
function fakeGitHub() {
  const branches = new Map<string, Map<string, string>>([["main", new Map([["src/a.ts", "const x = 1;\nexport default x;\n"], ["AGENTS.md", "Prefer const."]])]]);
  const calls: string[] = [];
  const b64 = (t: string) => Buffer.from(t).toString("base64");
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    calls.push(`${method} ${u.pathname}`);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const ok = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    let m: RegExpMatchArray | null;
    if (u.pathname === "/repos/acme/app") return ok(200, { default_branch: "main" });
    if ((m = u.pathname.match(/^\/repos\/acme\/app\/git\/ref\/heads\/(.+)$/))) {
      const name = decodeURIComponent(m[1]!);
      return branches.has(name) ? ok(200, { object: { sha: `sha-${name}` } }) : ok(404, {});
    }
    if (u.pathname === "/repos/acme/app/git/refs" && method === "POST") {
      branches.set(body.ref.replace("refs/heads/", ""), new Map(branches.get("main")));
      return ok(201, {});
    }
    if (u.pathname === "/repos/acme/app/contents/.cursor/rules") {
      return ok(200, [{ type: "file", name: "always.mdc" }, { type: "file", name: "api.mdc" }, { type: "dir", name: "nested" }]);
    }
    if (u.pathname === "/repos/acme/app/contents/.cursor/rules/always.mdc") return ok(200, { content: b64("---\nalwaysApply: true\n---\nRULE-ALWAYS"), sha: "r1" });
    if (u.pathname === "/repos/acme/app/contents/.cursor/rules/api.mdc") return ok(200, { content: b64("---\ndescription: API handlers\nglobs: src/api/**\n---\nRULE-API"), sha: "r2" });
    if ((m = u.pathname.match(/^\/repos\/acme\/app\/contents\/(.+)$/))) {
      const path = decodeURIComponent(m[1]!);
      if (method === "PUT") {
        branches.get(body.branch)!.set(path, Buffer.from(body.content, "base64").toString());
        return ok(200, {});
      }
      const files = branches.get(u.searchParams.get("ref")!)!;
      return files.has(path) ? ok(200, { content: b64(files.get(path)!), sha: "s1", size: 10 }) : ok(404, {});
    }
    if (u.pathname.startsWith("/repos/acme/app/compare/")) return ok(200, { files: [{ filename: "src/a.ts", status: "modified", patch: "-const x = 1;\n+const x = 2;" }] });
    if (u.pathname === "/repos/acme/app/pulls/12") return ok(200, { title: "Fix totals", body: "Totals were off." });
    if (u.pathname === "/repos/acme/app/pulls/12/files") return ok(200, [{ filename: "src/a.ts", status: "modified", patch: "@@ -1 +1 @@\n-const x = 1;\n+const x = 2;" }]);
    if (u.pathname === "/repos/acme/app/pulls/12/reviews" && method === "POST") {
      (fetchImpl as unknown as { lastReview: unknown }).lastReview = body;
      return ok(200, { html_url: "https://github.com/acme/app/pull/12#review-1" });
    }
    if (u.pathname === "/repos/acme/app/pulls") return ok(201, { html_url: "https://github.com/acme/app/pull/7", head: body.head });
    return ok(404, { message: "no route " + u.pathname });
  }) as unknown as typeof fetch;
  return { fetchImpl, branches, calls };
}

const ev: Array<{ label: string }> = [];
const ctx = { runId: "run_abc", stepId: "s1", runDir: "", putFile: async () => {}, addEvidence: (e: { label: string }) => (ev.push(e), e) } as unknown as ToolContext;

describe("GitHub file encodings", () => {
  it("keeps a CRLF file's line endings and a BOM when editing", async () => {
    const gh = fakeGitHub();
    gh.branches.get("main")!.set("win.txt", "\uFEFFone\r\ntwo\r\nthree\r\n");
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: gh.fetchImpl });
    const r = await repo.execute("repo_edit", { repo: "acme/app", path: "win.txt", old_string: "one\ntwo", new_string: "one\n1.5\ntwo" }, ctx);
    expect(r.isError).toBeFalsy();
    const branch = [...gh.branches.keys()].find((k) => k !== "main")!;
    expect(gh.branches.get(branch)!.get("win.txt")).toBe("\uFEFFone\r\n1.5\r\ntwo\r\nthree\r\n");
    await repo.execute("repo_write", { repo: "acme/app", path: "win.txt", content: "a\nb\n" }, ctx);
    expect(gh.branches.get(branch)!.get("win.txt")).toBe("a\r\nb\r\n");
  });
});

describe("GitHub cloud coding", () => {
  it("edits on its own branch, shows the diff and opens a pull request", async () => {
    const gh = fakeGitHub();
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: gh.fetchImpl });
    expect((await repo.execute("repo_read", { repo: "acme/app", path: "src/a.ts" }, ctx)).text).toContain("const x = 1;");
    const edit = await repo.execute("repo_edit", { repo: "acme/app", path: "src/a.ts", old_string: "const x = 1;", new_string: "const x = 2;" }, ctx);
    expect(edit.text).toContain("Committed to architect/run_abc");
    expect(gh.branches.get("architect/run_abc")!.get("src/a.ts")).toContain("const x = 2;");
    expect(gh.branches.get("main")!.get("src/a.ts")).toContain("const x = 1;");
    expect((await repo.execute("repo_diff", { repo: "acme/app" }, ctx)).text).toContain("+const x = 2;");
    expect((await repo.execute("repo_open_pr", { repo: "acme/app", title: "Bump x" }, ctx)).text).toBe("Opened https://github.com/acme/app/pull/7");
    expect(repo.tools.find((t) => t.name === "repo_open_pr")!.risk).toBe("irreversible");
    expect(await repo.rules()).toContain("Prefer const.");
  });

  it("keeps .cursorignore'd files away from cloud runs", async () => {
    const gh = fakeGitHub();
    gh.branches.get("main")!.set(".cursorignore", "secrets/\n");
    gh.branches.get("main")!.set("secrets/key.ts", "KEY");
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: gh.fetchImpl });
    const r = await repo.execute("repo_read", { repo: "acme/app", path: "secrets/key.ts" }, ctx);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("excluded from AI");
    expect((await repo.execute("repo_read", { repo: "acme/app", path: "src/a.ts" }, ctx)).text).toContain("const x = 1;");
  });

  it("gives cloud runs the repo's rule files and .cursor/rules (always in full, the rest listed)", async () => {
    const gh = fakeGitHub();
    const rules = await new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: gh.fetchImpl }).rules();
    expect(rules).toContain("Prefer const.");
    expect(rules).toContain("RULE-ALWAYS");
    expect(rules).not.toContain("RULE-API");
    expect(rules).toContain(".cursor/rules/api.mdc: API handlers");
    expect(rules).toContain("repo_read");
  });

  it("reads a pull request and posts a comment-only review (irreversible, so it is gated)", async () => {
    const gh = fakeGitHub();
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: gh.fetchImpl });
    expect(repo.tools.find((t) => t.name === "repo_pr_review")!.risk).toBe("irreversible");
    expect(repo.tools.find((t) => t.name === "repo_pr_diff")!.risk).toBe("read");
    const diff = await repo.execute("repo_pr_diff", { repo: "acme/app", number: 12 }, ctx);
    expect(diff.text).toContain("#12 Fix totals");
    expect(diff.text).toContain("+const x = 2;");
    const posted = await repo.execute("repo_pr_review", {
      repo: "acme/app", number: 12, body: "One defect.",
      comments: [{ path: "src/a.ts", line: 1, body: "x should stay 1" }, { path: "src/a.ts", line: 0, body: "dropped" }],
    }, ctx);
    expect(posted.text).toContain("1 inline comment");
    const sent = (gh.fetchImpl as unknown as { lastReview: { event: string; body: string; comments: unknown[] } }).lastReview;
    expect(sent.event).toBe("COMMENT");
    expect(sent.body).toContain("run_abc");
    expect(sent.comments).toEqual([{ path: "src/a.ts", line: 1, side: "RIGHT", body: "x should stay 1" }]);
    await expect(repo.execute("repo_pr_diff", { repo: "acme/app", number: -1 }, ctx)).rejects.toThrow(/pull request number/);
  });

  it("refuses repositories outside the allow list and parent paths", async () => {
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: fakeGitHub().fetchImpl });
    await expect(repo.execute("repo_read", { repo: "evil/other", path: "x" }, ctx)).rejects.toThrow(/not one of the repositories/);
    await expect(repo.execute("repo_read", { repo: "acme/app", path: "../x" }, ctx)).rejects.toThrow(/\.\./);
  });

  it("never lets a repo name of . or .. walk the token to another API endpoint", async () => {
    const gh = fakeGitHub();
    // No allow list (any repository), so only the name check stands between the model and /user.
    const repo = new GitHubInstrument({ token: "t", fetch: gh.fetchImpl });
    for (const name of ["../user", "acme/..", "./app", "../..", "acme/..."]) {
      await expect(repo.execute("repo_list", { repo: name }, ctx)).rejects.toThrow(/owner\/name/);
    }
    expect(gh.calls).toEqual([]);
  });

  it("reads ./paths and the root . as the paths they name", async () => {
    const gh = fakeGitHub();
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: gh.fetchImpl });
    expect((await repo.execute("repo_read", { repo: "acme/app", path: "./src/a.ts" }, ctx)).text).toContain("const x = 1;");
    expect(gh.calls.at(-1)).toBe("GET /repos/acme/app/contents/src/a.ts");
  });
});
