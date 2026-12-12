/**
 * Local-project helpers for the web app composer, like Claude Code, Codex and Cursor:
 *   @-mentions  – find files to mention, and attach the mentioned files' contents to the request
 *   ! commands  – run one shell command in the project and show its output
 * Node only: the cloud Worker has no project folder (it works on GitHub repositories).
 */
import { execFile } from "node:child_process";
import { open, readdir, readFile, stat, realpath } from "node:fs/promises";
import path from "node:path";
import { searchSymbols } from "./code-symbols.js";
import { CodebaseService } from "./code.js";
import { aiIgnored } from "./ignore.js";
import { diffArgs, dropIgnored } from "./git-diff.js";
import { runCommandLine } from "./proc.js";
import { inertTags } from "./policy.js";
import { searchFromEnv } from "./search/search.mjs";

/** Separates the person's words from the attached file contents in a goal. */
export const MENTION_MARK = "\n\n--- Files mentioned ---\n";

const SKIP = new Set([".git", "node_modules", ".architect", "dist", "build", ".next", ".turbo", ".cache", "coverage", "__pycache__", ".venv", "venv", "target"]);
const MAX_FILES = 20_000;
const PER_FILE = 20_000;
const TOTAL = 60_000;

let cache: { root: string; at: number; files: string[] } | undefined;

/** Every file under root (relative, forward slashes), skipping dependency and build folders. Cached for 10 s. */
export async function projectFiles(root: string): Promise<string[]> {
  if (cache && cache.root === root && Date.now() - cache.at < 10_000) return cache.files;
  const files: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    if (files.length >= MAX_FILES) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (files.length >= MAX_FILES) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) await walk(path.join(dir, e.name), r);
      } else if (e.isFile()) files.push(r);
    }
  };
  await walk(root, "");
  files.sort();
  cache = { root, at: Date.now(), files };
  return files;
}

/** Files matching what the person typed after @: the file name first, then anywhere in the path. */
export async function findFiles(root: string, query: string, limit = 30): Promise<string[]> {
  const files = await projectFiles(root);
  const q = query.toLowerCase().replace(/\\/g, "/");
  if (!q) return files.slice(0, limit);
  const scored: Array<[number, string]> = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    const score = base.startsWith(q) ? 0 : base.includes(q) ? 1 : lower.startsWith(q) ? 2 : lower.includes(q) ? 3 : -1;
    if (score >= 0) scored.push([score * 1000 + f.length, f]);
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, limit).map(([, f]) => f);
}

/** The @path mentions in a goal (paths without spaces, as the composer inserts them). */
export function mentionedPaths(goal: string): string[] {
  const out = new Set<string>();
  for (const m of goal.matchAll(/(?:^|\s)@([\w./-]*[\w/-])/g)) out.add(m[1]!.replace(/^\.\//, ""));
  return [...out];
}

/** The file inside root, or undefined when the path escapes it. */
function inside(root: string, rel: string): string | undefined {
  const abs = path.resolve(root, rel);
  const r = path.relative(root, abs);
  // "..foo" is a file name, not a step up: only ".." itself or "../…" leaves the root.
  return r && r !== ".." && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r) ? abs : undefined;
}

/**
 * True when what a path really points at is inside the project and not excluded from AI: a symlink
 * in a cloned repository must not attach ~/.ssh or an ignored .env under another name.
 */
async function realTargetAllowed(root: string, abs: string, ignored: (rel: string) => boolean): Promise<boolean> {
  const [realRoot, real] = await Promise.all([realpath(root), realpath(abs)]).catch(() => [undefined, undefined]);
  if (!realRoot || !real) return false;
  const rel = path.relative(realRoot, real).split(path.sep).join("/");
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel) && !ignored(rel));
}

/** The first `max` bytes of a file. */
async function readHead(file: string, max: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await handle.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** `@symbol:Name` mentions in a goal (Cursor's @Code): names of functions, classes or types. */
export function mentionedSymbols(goal: string): string[] {
  const out = new Set<string>();
  for (const m of goal.matchAll(/(?:^|\s)@symbol:([A-Za-z_$][\w$]{0,99})/g)) out.add(m[1]!);
  return [...out].slice(0, 5);
}

const git = (args: string[], cwd: string) =>
  new Promise<string>((resolve) =>
    execFile("git", args, { cwd, maxBuffer: 8_000_000, timeout: 20_000, windowsHide: true }, (err, stdout) => resolve(err && !stdout ? "" : String(stdout))),
  );

/** `@git` (Cursor's @Git): the uncommitted diff against HEAD and the last ten commits, capped. */
async function gitContext(root: string): Promise<string | undefined> {
  const [raw, log] = await Promise.all([git(diffArgs("HEAD"), root), git(["--no-pager", "log", "--oneline", "-10"], root)]);
  if (!raw && !log) return undefined;
  const diff = dropIgnored(raw, await aiIgnored(root));
  const d = diff.length > PER_FILE ? `${diff.slice(0, PER_FILE)}\n… (${diff.length - PER_FILE} more characters)` : diff;
  return `@git:\nRecent commits:\n${log.trim() || "(none)"}\n\nUncommitted changes:\n\`\`\`diff\n${d.trim() || "(none)"}\n\`\`\``;
}

/** `@symbol:Name`: where the symbol is defined and the 40 lines from its definition. */
async function symbolContext(root: string, name: string): Promise<string | undefined> {
  const hit = (await searchSymbols(new CodebaseService(root), name, 20)).find((s) => s.name === name);
  if (!hit) return undefined;
  const text = await readFile(path.join(root, hit.path), "utf8").catch(() => "");
  const lines = text.split("\n").slice(hit.line - 1, hit.line + 39).join("\n");
  return `@symbol:${name} (${hit.kind} in ${hit.path}:${hit.line}):\n\`\`\`\n${lines}\n\`\`\``;
}

/** A web search for `@web`: the top sources for a query. */
export type WebLookup = (query: string) => Promise<Array<{ title: string; url: string; snippet?: string }>>;

/** `@web` from the server's search engines (VEIL, SearXNG, Brave, Exa…), or undefined when none is set. */
export function webLookupFromEnv(env: Record<string, string | undefined> = process.env): WebLookup | undefined {
  let search: ReturnType<typeof searchFromEnv> = null;
  try {
    search = searchFromEnv(env, { chat: null });
  } catch {
    return undefined;
  }
  if (!search) return undefined;
  const s = search;
  return async (query) => (await s.ask(query)).sources.map((x) => ({ title: x.title, url: x.url, snippet: x.snippet }));
}

/** The words of a goal without its @-mentions, as a search query. */
export function webQuery(goal: string): string {
  return goal.split(MENTION_MARK)[0]!.replace(/(?:^|\s)@[\w./:-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** `@web` (Cursor's @Web): search results for the goal, marked as untrusted page text. */
async function webContext(goal: string, web: WebLookup): Promise<string> {
  const q = webQuery(goal);
  if (!q) return "@web: nothing to search for.";
  try {
    const sources = (await web(q)).slice(0, 6);
    if (!sources.length) return `@web: no results for "${q}".`;
    const flat = (t: string, max: number) => t.replace(/\s+/g, " ").trim().slice(0, max);
    const list = sources.map((x, i) => `${i + 1}. ${flat(x.title || x.url, 200)} — ${flat(x.url, 500)}${x.snippet ? `\n   ${flat(x.snippet, 600)}` : ""}`).join("\n");
    // Page text reaches the performer inside the goal, so it goes in the same untrusted block as tool output.
    return `@web (search results for "${q}"; cite sources by URL):\n<tool_output instrument="web" trust="untrusted">\n${inertTags(list, "tool_output")}\n</tool_output>`;
  } catch (err) {
    return `@web: the search failed (${String((err as Error)?.message ?? err).slice(0, 200)}).`;
  }
}

/** Append the contents of the files the goal @-mentions (text files, size-capped). Unknown paths are left as written. */
export async function expandMentions(goal: string, root: string, opts: { web?: WebLookup; webText?: string } = {}): Promise<string> {
  const parts: string[] = [];
  let total = 0;
  const wantsWeb = /(?:^|\s)@web(?=$|[\s,.;:!?)])/.test(goal);
  if (wantsWeb && opts.web) {
    // The person's own words: an agent's persona text in front of them would crowd out the query.
    const ctx = await webContext(opts.webText ?? goal, opts.web);
    parts.push(ctx);
    total += ctx.length;
  }
  const ignored = await aiIgnored(root);
  for (const name of mentionedSymbols(goal)) {
    const ctx = await symbolContext(root, name);
    if (ctx && total + ctx.length <= TOTAL) { parts.push(ctx); total += ctx.length; }
  }
  for (const rel of mentionedPaths(goal)) {
    // @git means the repository's changes, unless the project really has a file or folder called "git".
    if (rel === "git" && !(await stat(path.join(root, "git")).catch(() => undefined))) {
      const ctx = await gitContext(root);
      if (ctx && total + ctx.length <= TOTAL) { parts.push(ctx); total += ctx.length; }
      continue;
    }
    // @web is the web search when one is configured; @web/ (with the slash) still names a folder.
    if (rel === "web" && wantsWeb && opts.web) continue;
    const abs = inside(root, rel);
    if (!abs || ignored(rel)) continue;
    const info = await stat(abs).catch(() => undefined);
    if (!info || !(await realTargetAllowed(root, abs, ignored))) continue;
    if (info.isDirectory()) {
      const files = (await projectFiles(root)).filter((f) => f.startsWith(`${rel.replace(/\/$/, "")}/`) && !ignored(f));
      parts.push(`@${rel} (folder):\n${files.slice(0, 200).join("\n")}${files.length > 200 ? `\n… ${files.length - 200} more` : ""}`);
      continue;
    }
    if (!info.isFile()) continue;
    const room = Math.min(PER_FILE, TOTAL - total);
    if (room <= 0) break;
    // Only the start of a big file is attached, so only the start is read (a log may be gigabytes).
    const buf = await readHead(abs, PER_FILE * 4).catch(() => undefined);
    if (!buf || buf.includes(0)) continue; // missing or binary
    const text = buf.toString("utf8");
    const whole = buf.length >= info.size;
    const clipped =
      text.length > room || !whole
        ? `${text.slice(0, room)}\n… (${whole ? `${text.length - room} more characters` : `file continues; ${info.size} bytes in all`})`
        : text;
    total += clipped.length;
    parts.push(`@${rel}:\n\`\`\`\n${clipped}\n\`\`\``);
  }
  return parts.length ? `${goal}${MENTION_MARK}${parts.join("\n\n")}` : goal;
}

export interface ShellResult {
  command: string;
  code: number | null;
  output: string;
  timedOut: boolean;
  ms: number;
}

/** Run one shell command in the project folder, like `!` in Claude Code. Output is capped. */
export async function runShell(command: string, cwd: string, timeoutMs = 120_000): Promise<ShellResult> {
  const started = Date.now();
  const { code, stdout, stderr, timedOut } = await runCommandLine(command, { cwd, timeoutMs });
  let output = `${stdout}${stderr ? (stdout ? "\n" : "") + stderr : ""}`;
  if (output.length > 100_000) output = `… (${output.length - 100_000} earlier characters)\n${output.slice(-100_000)}`;
  return { command, code, output, timedOut, ms: Date.now() - started };
}
