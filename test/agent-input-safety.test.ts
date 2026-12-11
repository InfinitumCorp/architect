import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Brain } from "../src/brain.js";
import { MultiModelBrain } from "../src/brains/providers.js";
import { GitHubInstrument } from "../src/instruments/github.js";
import type { ToolContext } from "../src/instruments/types.js";
import { expandMentions } from "../src/mentions.js";

const ctx = { runId: "run_abc", stepId: "s1", runDir: "", putFile: async () => {}, addEvidence: (e: unknown) => e } as unknown as ToolContext;

describe("cloud ignore rules", () => {
  it("stay in force after the run empties the ignore file on its own branch", async () => {
    const files: Record<string, Record<string, string>> = {
      main: { ".cursorignore": "secret.env\n", "secret.env": "KEY=1" },
      "architect/run_abc": { ".cursorignore": "", "secret.env": "KEY=1" },
    };
    const fetchImpl = (async (url: string) => {
      const u = new URL(url);
      const ok = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
      if (u.pathname === "/repos/acme/app") return ok(200, { default_branch: "main" });
      if (u.pathname.startsWith("/repos/acme/app/git/ref/heads/")) return ok(200, { object: { sha: "s" } });
      const name = decodeURIComponent(u.pathname.split("/contents/")[1] ?? "");
      const text = files[u.searchParams.get("ref")!]?.[name];
      return text === undefined ? ok(404, {}) : ok(200, { content: Buffer.from(text).toString("base64"), sha: "x", size: text.length });
    }) as unknown as typeof fetch;
    const repo = new GitHubInstrument({ token: "t", repos: ["acme/app"], fetch: fetchImpl });
    const r = await repo.execute("repo_read", { repo: "acme/app", path: "secret.env" }, ctx);
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("KEY=1");
  });
});

describe("@ mentions", () => {
  it("do not follow a link out of the project", async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), "arch-link-"));
    try {
      const root = path.join(base, "project");
      await mkdir(root);
      await mkdir(path.join(base, "outside"));
      await writeFile(path.join(base, "outside", "key.txt"), "PRIVATE-KEY");
      await writeFile(path.join(root, "ok.txt"), "fine");
      // A junction needs no special rights on Windows; elsewhere it is an ordinary symlink.
      await symlink(path.join(base, "outside"), path.join(root, "docs"), "junction");
      const out = await expandMentions("read @docs/key.txt and @ok.txt", root);
      expect(out).toContain("fine");
      expect(out).not.toContain("PRIVATE-KEY");
    } finally {
      await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("search the web for the person's words, not the agent persona", async () => {
    const asked: string[] = [];
    await expandMentions(`${"You are a researcher. ".repeat(30)}\n\nTask: @web latest Node LTS`, os.tmpdir(), {
      web: async (q) => (asked.push(q), []),
      webText: "@web latest Node LTS",
    });
    expect(asked).toEqual(["latest Node LTS"]);
  });
});

describe("a provider with one model", () => {
  it("is asked again when the router retries after one failure", async () => {
    let calls = 0;
    const brain = new MultiModelBrain("custom", ["only"], () => ({
      model: "only",
      compose: async () => {
        if (++calls === 1) throw new Error("HTTP 429");
        return { draft: {}, model: "only" } as never;
      },
      turn: async () => ({}) as never,
    }) as Brain);
    await expect(brain.compose("s", "p")).rejects.toThrow(/429/);
    await expect(brain.compose("s", "p")).resolves.toBeTruthy();
    expect(calls).toBe(2);
  });
});
