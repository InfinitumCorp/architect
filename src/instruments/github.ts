import { truncate } from "../policy.js";
import { toCrlf, usesCrlf } from "./eol.js";
import { lineDiff } from "./diff.js";
import { parseRule, RULE_DIRS, rulesPrompt, type ProjectRule } from "../project-rules.js";
import { IGNORE_FILES, isIgnored, parseIgnore } from "../ignore.js";
import type { Instrument, ToolContext, ToolOutput, ToolSpec } from "./types.js";

/**
 * Cloud coding on GitHub: the agent reads and searches a repository, commits its edits to its own
 * branch (architect/<run id>), shows the diff, and opens a pull request — which, like every
 * irreversible action, waits for a person's approval. Works in the Cloudflare Worker (fetch only).
 */
export interface GitHubOptions {
  /** A fine-grained token with contents and pull-request access to the allowed repositories. */
  token: string;
  /** owner/name repositories the agent may touch. Empty means every repository the token reaches. */
  repos?: string[];
  fetch?: typeof fetch;
  api?: string;
}

const RULE_FILES = ["ARCHITECT.md", "AGENTS.md", "CLAUDE.md", ".cursorrules", "GROK.md"];

const toB64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64Bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0));
/** The file's text, or undefined when it is not UTF-8 (editing it as text would corrupt it). A BOM is kept. */
const utf8Text = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
};
const fromB64 = (b64: string) => utf8Text(b64Bytes(b64)) ?? new TextDecoder().decode(b64Bytes(b64));

const repoProp = { repo: { type: "string", description: "owner/name" } };

const PR_FILE_PAGES = 3;

export class GitHubInstrument implements Instrument {
  name = "repo";
  description = "A GitHub repository, in the cloud. Read, search and edit files on the run's own branch, review the diff, and open a pull request.";
  private f: typeof fetch;
  private api: string;
  private branches = new Map<string, string>();

  constructor(private opts: GitHubOptions) {
    this.f = opts.fetch ?? ((...a) => fetch(...a));
    this.api = (opts.api ?? "https://api.github.com").replace(/\/$/, "");
  }

  tools: ToolSpec[] = [
    { name: "repo_list", description: "List a folder of the repository (default: the root) on the run's branch.", input_schema: { type: "object", properties: { ...repoProp, path: { type: "string" } }, required: ["repo"] }, permission: "workspace.read", risk: "read" },
    { name: "repo_read", description: "Read a text file from the repository on the run's branch.", input_schema: { type: "object", properties: { ...repoProp, path: { type: "string" } }, required: ["repo", "path"] }, permission: "workspace.read", risk: "read" },
    { name: "repo_search", description: "Search code in the repository's default branch (GitHub code search syntax). Returns matching paths.", input_schema: { type: "object", properties: { ...repoProp, query: { type: "string" } }, required: ["repo", "query"] }, permission: "workspace.read", risk: "read" },
    {
      name: "repo_edit",
      description: "Edit a file by exact string replacement (old_string must be unique) and commit it to the run's branch. Returns the diff.",
      input_schema: { type: "object", properties: { ...repoProp, path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, message: { type: "string" } }, required: ["repo", "path", "old_string", "new_string"] },
      permission: "workspace.write",
      risk: "write",
    },
    {
      name: "repo_write",
      description: "Create or replace a whole file and commit it to the run's branch.",
      input_schema: { type: "object", properties: { ...repoProp, path: { type: "string" }, content: { type: "string" }, message: { type: "string" } }, required: ["repo", "path", "content"] },
      permission: "workspace.write",
      risk: "write",
    },
    { name: "repo_diff", description: "Show every change on the run's branch compared with the default branch.", input_schema: { type: "object", properties: { ...repoProp }, required: ["repo"] }, permission: "workspace.read", risk: "read" },
    {
      name: "repo_pr_diff",
      description: "Read an existing pull request (by number): its title, description and the patch of every changed file, for review.",
      input_schema: { type: "object", properties: { ...repoProp, number: { type: "integer" } }, required: ["repo", "number"] },
      permission: "workspace.read",
      risk: "read",
    },
    {
      name: "repo_pr_review",
      description:
        "Post a review on a pull request: a summary plus optional inline comments on lines of the new version (path, line, body). " +
        "Only real defects. It never approves or requests changes; a person approves posting it first.",
      input_schema: {
        type: "object",
        properties: {
          ...repoProp,
          number: { type: "integer" },
          body: { type: "string" },
          comments: { type: "array", items: { type: "object", properties: { path: { type: "string" }, line: { type: "integer" }, body: { type: "string" } }, required: ["path", "line", "body"] } },
        },
        required: ["repo", "number", "body"],
      },
      permission: "workspace.write",
      risk: "irreversible",
    },
    {
      name: "repo_open_pr",
      description: "Open a pull request from the run's branch into the default branch. A person approves this first.",
      input_schema: { type: "object", properties: { ...repoProp, title: { type: "string" }, body: { type: "string" } }, required: ["repo", "title"] },
      permission: "workspace.write",
      risk: "irreversible",
    },
  ];

  private async gh(path: string, init: RequestInit = {}): Promise<{ status: number; data: any }> {
    const res = await this.f(`${this.api}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.opts.token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "architect-agent",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    const text = await res.text();
    let data: any = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    return { status: res.status, data };
  }

  private repo(input: Record<string, unknown>): string {
    const r = String(input.repo ?? "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
    // "." and ".." are never GitHub names: in a URL they would walk out of /repos to another endpoint.
    if (!/^[\w.-]+\/[\w.-]+$/.test(r) || r.split("/").some((part) => /^\.+$/.test(part))) throw new Error(`repo must be owner/name, got "${r}"`);
    const allowed = this.opts.repos ?? [];
    if (allowed.length && !allowed.some((a) => a.toLowerCase() === r.toLowerCase())) throw new Error(`${r} is not one of the repositories this server may change`);
    return r;
  }

  private static path(p: unknown) {
    const s = String(p ?? "").replace(/^\/+/, "");
    const parts = s.split("/").filter((part) => part !== "."); // "./src" and "." (the root) mean what they say
    if (parts.some((part) => part === "..")) throw new Error("path may not contain ..");
    return parts.map(encodeURIComponent).join("/");
  }

  private async defaultBranch(repo: string): Promise<string> {
    const r = await this.gh(`/repos/${repo}`);
    if (r.status !== 200) throw new Error(`cannot open ${repo}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    return r.data.default_branch as string;
  }

  /** The run's branch, created from the default branch on first write. */
  private async branch(repo: string, runId: string, create: boolean): Promise<{ name: string; exists: boolean; base: string }> {
    const name = `architect/${runId}`;
    const base = await this.defaultBranch(repo);
    const key = `${repo}#${runId}`;
    if (this.branches.has(key)) return { name, exists: true, base };
    const found = await this.gh(`/repos/${repo}/git/ref/heads/${name}`);
    if (found.status === 200) {
      this.branches.set(key, name);
      return { name, exists: true, base };
    }
    if (!create) return { name, exists: false, base };
    const head = await this.gh(`/repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`);
    if (head.status !== 200) throw new Error(`cannot read ${base}: HTTP ${head.status}`);
    const made = await this.gh(`/repos/${repo}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${name}`, sha: head.data.object.sha }) });
    if (made.status !== 201) throw new Error(`cannot create branch ${name}: HTTP ${made.status} ${JSON.stringify(made.data).slice(0, 200)}`);
    this.branches.set(key, name);
    return { name, exists: true, base };
  }

  private async readFileAt(repo: string, path: string, ref: string): Promise<{ text: string; sha: string; utf8: boolean } | undefined> {
    const r = await this.gh(`/repos/${repo}/contents/${GitHubInstrument.path(path)}?ref=${encodeURIComponent(ref)}`);
    if (r.status === 404) return undefined;
    if (r.status !== 200) throw new Error(`cannot read ${path}: HTTP ${r.status}`);
    if (Array.isArray(r.data)) throw new Error(`${path} is a folder`);
    if (r.data.size > 1_000_000) throw new Error(`${path} is larger than 1 MB`);
    const text = utf8Text(b64Bytes(r.data.content ?? ""));
    return { text: text ?? fromB64(r.data.content ?? ""), sha: r.data.sha, utf8: text !== undefined };
  }

  private async commit(repo: string, runId: string, path: string, content: string, message: string, sha?: string) {
    const b = await this.branch(repo, runId, true);
    const r = await this.gh(`/repos/${repo}/contents/${GitHubInstrument.path(path)}`, {
      method: "PUT",
      body: JSON.stringify({ message, content: toB64(content), branch: b.name, ...(sha ? { sha } : {}) }),
    });
    if (r.status !== 200 && r.status !== 201) throw new Error(`commit failed for ${path}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    return b.name;
  }

  /** Rule files from the default branch of the allowed repositories (only when exactly one is allowed). */
  async rules(): Promise<string> {
    const repos = this.opts.repos ?? [];
    if (repos.length !== 1) return "";
    const repo = repos[0]!;
    const base = await this.defaultBranch(repo).catch(() => "");
    if (!base) return "";
    const parts: string[] = [];
    for (const name of RULE_FILES) {
      const f = await this.readFileAt(repo, name, base).catch(() => undefined);
      if (f?.text.trim()) parts.push(`--- ${repo}/${name} ---\n${truncate(f.text.trim(), 8_000)}`);
    }
    // .cursor/rules and .architect/rules (top level of each, up to 20 files): always rules in full, the rest listed.
    const rules: ProjectRule[] = [];
    for (const dir of RULE_DIRS) {
      const list = await this.gh(`/repos/${repo}/contents/${GitHubInstrument.path(dir)}?ref=${encodeURIComponent(base)}`).catch(() => undefined);
      if (list?.status !== 200 || !Array.isArray(list.data)) continue;
      const files = (list.data as Array<{ type: string; name: string }>).filter((i) => i.type === "file" && /\.(mdc|md)$/i.test(i.name)).slice(0, 20);
      for (const item of files) {
        const f = await this.readFileAt(repo, `${dir}/${item.name}`, base).catch(() => undefined);
        if (f?.text.trim()) rules.push(parseRule(`${dir}/${item.name}`, f.text));
      }
    }
    const scoped = rulesPrompt(rules);
    if (scoped) parts.push(scoped.replace("read one with workspace_read", "read one with repo_read"));
    return parts.join("\n\n");
  }

  private ignoreCache = new Map<string, { at: number; p: Promise<(rel: string) => boolean> }>();

  /** The repository's .architectignore / .cursorignore at a ref, as a predicate (cached for a minute). */
  private ignored(repo: string, ref: string): Promise<(rel: string) => boolean> {
    const key = `${repo}@${ref}`;
    const cached = this.ignoreCache.get(key);
    let hit = cached && Date.now() - cached.at < 60_000 ? cached.p : undefined;
    if (!hit) {
      hit = (async () => {
        let text = "";
        for (const name of IGNORE_FILES) text += `${(await this.readFileAt(repo, name, ref).catch(() => undefined))?.text ?? ""}\n`;
        const rules = parseIgnore(text);
        return rules.length ? (rel: string) => isIgnored(rules, rel) : () => false;
      })();
      this.ignoreCache.set(key, { at: Date.now(), p: hit });
    }
    return hit;
  }

  /**
   * What the model may not read on this run. The default branch's rules always apply: the run's own
   * branch can add exclusions, but editing the ignore file there must not lift one.
   */
  private async excluded(repo: string, b: { exists: boolean; name: string; base: string }): Promise<(rel: string) => boolean> {
    const base = await this.ignored(repo, b.base);
    if (!b.exists) return base;
    const own = await this.ignored(repo, b.name);
    return (rel) => base(rel) || own(rel);
  }

  private static prNumber(v: unknown): number {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error("number must be a pull request number");
    return n;
  }

  async execute(tool: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
    const repo = this.repo(input);
    const path = String(input.path ?? "").replace(/^\/+/, "");
    const b = await this.branch(repo, ctx.runId, false);
    const ref = b.exists ? b.name : b.base;
    switch (tool) {
      case "repo_list": {
        const r = await this.gh(`/repos/${repo}/contents/${GitHubInstrument.path(path)}?ref=${encodeURIComponent(ref)}`);
        if (r.status !== 200) return { text: `Cannot list ${path || "/"}: HTTP ${r.status}`, isError: true };
        const items = Array.isArray(r.data) ? r.data : [r.data];
        return { text: items.map((i: any) => (i.type === "dir" ? `${i.name}/` : i.name)).join("\n") || "(empty)" };
      }
      case "repo_read": {
        if ((await this.excluded(repo, b))(path)) return { text: `${path} is excluded from AI by the repository's .architectignore / .cursorignore.`, isError: true };
        const f = await this.readFileAt(repo, path, ref);
        return f ? { text: truncate(f.text, 40_000) } : { text: `${path} does not exist on ${ref}.`, isError: true };
      }
      case "repo_search": {
        const q = encodeURIComponent(`${String(input.query)} repo:${repo}`);
        const r = await this.gh(`/search/code?q=${q}&per_page=50`);
        if (r.status !== 200) return { text: `Search failed: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`, isError: true };
        const skip = await this.excluded(repo, b);
        const paths = (r.data.items ?? []).map((i: any) => i.path as string).filter((p: string) => !skip(p));
        return { text: paths.length ? paths.join("\n") : "No matches (code search covers the default branch only)." };
      }
      case "repo_edit": {
        // The diff returned below would show an excluded file's lines to the model.
        if ((await this.excluded(repo, b))(path)) return { text: `${path} is excluded from AI by the repository's .architectignore / .cursorignore.`, isError: true };
        const f = await this.readFileAt(repo, path, ref);
        if (!f) return { text: `${path} does not exist; create it with repo_write.`, isError: true };
        if (!f.utf8) return { text: `${path} is not UTF-8 text, so editing it here would corrupt it.`, isError: true };
        let oldS = String(input.old_string);
        let newS = String(input.new_string);
        let count = oldS ? f.text.split(oldS).length - 1 : 0;
        // Models write \n; keep a CRLF file's own line endings, as workspace_edit does.
        if (count === 0 && oldS.includes("\n") && usesCrlf(f.text)) {
          oldS = toCrlf(oldS);
          count = f.text.split(oldS).length - 1;
        }
        if (usesCrlf(f.text)) newS = toCrlf(newS);
        if (count === 0) return { text: `old_string was not found in ${path}. Read the file and copy the text exactly.`, isError: true };
        if (count > 1) return { text: `old_string matches ${count} places in ${path}; add surrounding lines to make it unique.`, isError: true };
        const after = f.text.replace(oldS, () => newS);
        const branch = await this.commit(repo, ctx.runId, path, after, String(input.message ?? `Edit ${path}`), f.sha);
        const diff = lineDiff(f.text, after, path);
        ctx.addEvidence({ kind: "file", label: `edited ${repo}/${path}`, content: truncate(diff, 6_000) });
        return { text: `Committed to ${branch}.\n${truncate(diff, 4_000)}` };
      }
      case "repo_write": {
        const prev = await this.readFileAt(repo, path, ref);
        const content = prev?.utf8 && usesCrlf(prev.text) ? toCrlf(String(input.content)) : String(input.content);
        // A new run branch starts from base, so the file's blob sha is the same there.
        const sha = prev?.sha;
        const branch = await this.commit(repo, ctx.runId, path, content, String(input.message ?? `${prev ? "Update" : "Add"} ${path}`), sha);
        ctx.addEvidence({ kind: "file", label: `${prev ? "rewrote" : "created"} ${repo}/${path}`, content: truncate(lineDiff(prev?.text ?? "", content, path), 6_000) });
        return { text: `Committed ${path} to ${branch}.` };
      }
      case "repo_diff": {
        if (!b.exists) return { text: "No changes yet: the run's branch does not exist." };
        const r = await this.gh(`/repos/${repo}/compare/${encodeURIComponent(b.base)}...${encodeURIComponent(b.name)}`);
        if (r.status !== 200) return { text: `Compare failed: HTTP ${r.status}`, isError: true };
        const skip = await this.excluded(repo, b);
        const files = (r.data.files ?? []) as Array<{ filename: string; status: string; patch?: string }>;
        return { text: truncate(files.map((x) => `${x.status} ${x.filename}\n${skip(x.filename) ? "(excluded from AI)" : x.patch ?? ""}`).join("\n\n") || "No changes.", 30_000) };
      }
      case "repo_pr_diff": {
        const n = GitHubInstrument.prNumber(input.number);
        const pr = await this.gh(`/repos/${repo}/pulls/${n}`);
        if (pr.status !== 200) return { text: `Cannot read pull request #${n}: HTTP ${pr.status}`, isError: true };
        const files: Array<{ filename: string; status: string; patch?: string }> = [];
        let more = false;
        for (let page = 1; page <= PR_FILE_PAGES; page++) {
          const r = await this.gh(`/repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`);
          if (r.status !== 200) return { text: `Cannot read the files of #${n}: HTTP ${r.status}`, isError: true };
          files.push(...(r.data as typeof files));
          more = (r.data as unknown[]).length === 100;
          if (!more) break;
        }
        const skip = await this.excluded(repo, b);
        const patch = files
          .map((x) => `${x.status} ${x.filename}\n${skip(x.filename) ? "(excluded from AI)" : x.patch ?? "(no textual patch)"}`)
          .join("\n\n");
        // Unread files must not pass as reviewed.
        const unread = more ? `\nNot every changed file is shown: only the first ${files.length}.\n` : "";
        return { text: truncate(`#${n} ${pr.data.title}\n${pr.data.body ?? ""}\n${unread}\n${patch}`, 40_000) };
      }
      case "repo_pr_review": {
        const n = GitHubInstrument.prNumber(input.number);
        const comments = (Array.isArray(input.comments) ? input.comments : [])
          .filter((c: any) => c && typeof c.path === "string" && Number.isInteger(c.line) && c.line > 0 && typeof c.body === "string" && c.body.trim())
          .slice(0, 30)
          .map((c: any) => ({ path: c.path, line: c.line, side: "RIGHT", body: String(c.body).slice(0, 4_000) }));
        const r = await this.gh(`/repos/${repo}/pulls/${n}/reviews`, {
          method: "POST",
          body: JSON.stringify({ event: "COMMENT", body: `${String(input.body).slice(0, 20_000)}\n\nReviewed by :\\ARCHITECT\\ run ${ctx.runId}.`, comments }),
        });
        if (r.status !== 200) return { text: `Could not post the review: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`, isError: true };
        ctx.addEvidence({ kind: "url", label: "pull request review", content: r.data.html_url ?? `https://github.com/${repo}/pull/${n}` });
        return { text: `Posted a review on #${n} with ${comments.length} inline comment(s).` };
      }
      case "repo_open_pr": {
        if (!b.exists) return { text: "Nothing to propose: make changes first.", isError: true };
        const r = await this.gh(`/repos/${repo}/pulls`, {
          method: "POST",
          body: JSON.stringify({ title: String(input.title).slice(0, 200), body: `${String(input.body ?? "")}\n\nOpened by :\\ARCHITECT\\ run ${ctx.runId}.`, head: b.name, base: b.base }),
        });
        if (r.status !== 201) return { text: `Could not open the pull request: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`, isError: true };
        ctx.addEvidence({ kind: "url", label: "pull request", content: r.data.html_url });
        return { text: `Opened ${r.data.html_url}` };
      }
      default:
        throw new Error(`unknown repo tool ${tool}`);
    }
  }
}
