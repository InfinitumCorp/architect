import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { CodebaseService } from "./code.js";
import { aiIgnored } from "./ignore.js";
import { DIFF_CONFIG, DIFF_FLAGS, diffArgs } from "./git-diff.js";
import { dropIgnored, safeRef } from "./code-assist.js";

// Read-only source control for the Code IDE (Cursor's Source Control / GitLens-style views).
// Only `git` is run, via execFile (never a shell); nothing is staged, committed or changed.

function run(root: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", ["--no-pager", ...args], { cwd: root, maxBuffer: 16_000_000, timeout: 30_000, windowsHide: true }, (err, stdout) => {
      resolve(err && !stdout ? null : String(stdout || ""));
    });
  });
}

const inRepo = async (root: string) => (await run(root, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true";

/** The project folder's path inside its repository ("app/"), empty at the top. */
const prefixOf = async (root: string) => (await run(root, ["rev-parse", "--show-prefix"]))?.replace(/\r?\n$/, "") ?? "";

/** A combined (merge conflict) header ignores --relative; make it name the file from the project folder too. */
const relativeCombined = (patch: string, prefix: string) => (prefix ? patch.replaceAll(`\ndiff --cc ${prefix}`, "\ndiff --cc ").replace(`diff --cc ${prefix}`, "diff --cc ") : patch);

export interface ChangedFile { path: string; index: string; worktree: string; renamedFrom?: string }
export interface GitStatus {
  git: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: ChangedFile[];
  clean: boolean;
}

/** Parse `git status --porcelain=v1 -b -z` output. */
export function parseStatus(out: string): Omit<GitStatus, "git" | "clean"> {
  const parts = out.split("\0");
  let branch: string | null = null, upstream: string | null = null, ahead = 0, behind = 0;
  const files: ChangedFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (!p) continue;
    if (p.startsWith("## ")) {
      const m = /^## (?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(p);
      if (m) {
        branch = m[1]!.startsWith("HEAD (no branch)") ? null : m[1]!;
        upstream = m[2] ?? null;
        const a = /ahead (\d+)/.exec(m[3] ?? ""), b = /behind (\d+)/.exec(m[3] ?? "");
        ahead = a ? Number(a[1]) : 0;
        behind = b ? Number(b[1]) : 0;
      }
      continue;
    }
    const index = p[0]!, worktree = p[1]!, file = p.slice(3);
    const entry: ChangedFile = { path: file, index, worktree };
    // With -z a rename/copy is followed by a second NUL-separated field: the original path.
    if (index === "R" || index === "C" || worktree === "R" || worktree === "C") entry.renamedFrom = parts[++i];
    files.push(entry);
  }
  return { branch, upstream, ahead, behind, files };
}

export async function gitStatus(code: CodebaseService): Promise<GitStatus> {
  const root = code.root;
  if (!(await inRepo(root))) return { git: false, branch: null, upstream: null, ahead: 0, behind: 0, files: [], clean: true };
  const out = (await run(root, ["status", "--porcelain=v1", "-b", "-z", "--untracked-files=normal", "--", "."])) ?? "";
  const s = parseStatus(out);
  const ignored = await aiIgnored(root);
  // Porcelain paths start at the repository top; ignore rules and file opening start at the project folder.
  const prefix = await prefixOf(root);
  const local = (p: string) => (p.startsWith(prefix) ? p.slice(prefix.length) : p);
  const files = s.files
    .map((f) => ({ ...f, path: local(f.path), ...(f.renamedFrom === undefined ? {} : { renamedFrom: local(f.renamedFrom) }) }))
    .filter((f) => !ignored(f.path));
  return { git: true, ...s, files, clean: files.length === 0 };
}

export interface Branch { name: string; current: boolean; upstream: string | null; sha: string; subject: string }

export async function gitBranches(code: CodebaseService): Promise<{ git: boolean; branches: Branch[] }> {
  const root = code.root;
  if (!(await inRepo(root))) return { git: false, branches: [] };
  const out = (await run(root, ["for-each-ref", "refs/heads", "--format=%(HEAD)\t%(refname:short)\t%(upstream:short)\t%(objectname:short)\t%(subject)"])) ?? "";
  const branches = out.split("\n").filter(Boolean).map((l) => {
    const [head, name, upstream, sha, ...subject] = l.split("\t");
    return { name: name!, current: head === "*", upstream: upstream || null, sha: sha!, subject: subject.join("\t") };
  });
  return { git: true, branches };
}

export interface Commit { sha: string; author: string; date: string; subject: string }

/** Recent commits, optionally only those touching one project file (follows renames). */
export async function gitLog(code: CodebaseService, opts: { path?: string; max?: number } = {}): Promise<{ git: boolean; commits: Commit[] }> {
  const root = code.root;
  if (!(await inRepo(root))) return { git: false, commits: [] };
  const max = Math.min(Math.max(opts.max ?? 30, 1), 200);
  const args = ["log", `-${max}`, "--format=%h%x09%an%x09%aI%x09%s"];
  if (opts.path) {
    const rel = code.rel(await code.resolve(opts.path));
    await code.assertAiAllowed(rel);
    args.push("--follow", "--", rel);
  }
  const out = (await run(root, args)) ?? "";
  const commits = out.split("\n").filter(Boolean).map((l) => {
    const [sha, author, date, ...subject] = l.split("\t");
    return { sha: sha!, author: author!, date: date!, subject: subject.join("\t") };
  });
  return { git: true, commits };
}

export interface BlameLine { line: number; sha: string; author: string; date: string; summary: string }

/** Parse `git blame --line-porcelain` output into one record per line. */
export function parseBlame(out: string): BlameLine[] {
  const lines: BlameLine[] = [];
  let cur: Partial<BlameLine> | null = null;
  for (const l of out.split("\n")) {
    const head = /^([0-9a-f]{7,40}) \d+ (\d+)(?: \d+)?$/.exec(l);
    if (head) { cur = { sha: head[1]!.slice(0, 8), line: Number(head[2]) }; continue; }
    if (!cur) continue;
    if (l.startsWith("author ")) cur.author = l.slice(7);
    else if (l.startsWith("author-time ")) cur.date = new Date(Number(l.slice(12)) * 1000).toISOString();
    else if (l.startsWith("summary ")) cur.summary = l.slice(8);
    else if (l.startsWith("\t")) {
      lines.push({ line: cur.line!, sha: cur.sha!, author: cur.author ?? "", date: cur.date ?? "", summary: cur.summary ?? "" });
      cur = null;
    }
  }
  return lines;
}

/** Who last changed each line (GitLens-style blame) for one project file. */
export async function gitBlame(code: CodebaseService, relPath: string): Promise<{ git: boolean; path: string; lines: BlameLine[] }> {
  const root = code.root;
  const rel = code.rel(await code.resolve(relPath));
  await code.assertAiAllowed(rel);
  if (!(await inRepo(root))) return { git: false, path: rel, lines: [] };
  const out = await run(root, ["blame", "--line-porcelain", "--", rel]);
  return { git: true, path: rel, lines: out ? parseBlame(out) : [] };
}

// ───────────────────────────── Merge conflicts ─────────────────────────────

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** Number of conflict blocks (a `<<<<<<<` line at the start of a line) in a file's text. */
export function countConflictBlocks(text: string): number {
  return (text.match(/^<<<<<<< /gm) ?? []).length;
}

/** Files with unmerged paths (a merge, rebase or cherry-pick in progress) and how many conflict blocks each still holds. */
export async function gitConflicts(code: CodebaseService): Promise<{ git: boolean; files: Array<{ path: string; state: string; blocks: number }> }> {
  const st = await gitStatus(code);
  if (!st.git) return { git: false, files: [] };
  const files: Array<{ path: string; state: string; blocks: number }> = [];
  for (const f of st.files) {
    const state = f.index + f.worktree;
    if (!UNMERGED.has(state)) continue;
    let blocks = 0;
    try { blocks = countConflictBlocks((await code.read(f.path)).content); } catch { /* deleted or unreadable on one side */ }
    files.push({ path: f.path, state, blocks });
  }
  return { git: true, files };
}

// ───────────────────────────── Commit view ─────────────────────────────

export interface CommitView { git: boolean; ref: string; sha: string; author: string; date: string; subject: string; body: string; patch: string; truncated: boolean }

/** One commit as a read-only view (Cursor's / GitLens' commit details): header plus patch, AI-ignored files left out. */
export async function gitShow(code: CodebaseService, ref: string, maxBytes = 200_000): Promise<CommitView> {
  const empty: CommitView = { git: false, ref, sha: "", author: "", date: "", subject: "", body: "", patch: "", truncated: false };
  if (!safeRef(ref)) throw new Error("invalid ref");
  const root = code.root;
  if (!(await inRepo(root))) return empty;
  const sep = String.fromCharCode(30);
  const head = await run(root, ["show", "-s", `--format=%H${sep}%an${sep}%aI${sep}%s${sep}%b`, ref, "--"]);
  if (!head) throw new Error(`unknown ref: ${ref}`);
  const [sha = "", author = "", date = "", subject = "", ...rest] = head.trimEnd().split(sep);
  // A merge is shown against its first parent: what it brought in, with headers the ignore filter can read.
  const raw = (await run(root, [...DIFF_CONFIG, "show", "--format=", "--patch", "--diff-merges=first-parent", ...DIFF_FLAGS, ref, "--"])) ?? "";
  const kept = dropIgnored(raw, await aiIgnored(root));
  const truncated = kept.length > maxBytes;
  return { git: true, ref, sha, author, date, subject, body: rest.join(sep).trim(), patch: truncated ? kept.slice(0, maxBytes) : kept, truncated };
}

// ───────────────────────────── Working-tree diff ─────────────────────────────

export interface WorkingDiff { git: boolean; staged: boolean; path: string | null; patch: string; truncated: boolean }

/** Uncommitted changes as a read-only patch (Cursor's Source Control diff), optionally staged-only or one file. AI-ignored files left out. */
export async function gitDiff(code: CodebaseService, opts: { path?: string; staged?: boolean; maxBytes?: number } = {}): Promise<WorkingDiff> {
  const staged = !!opts.staged, rel = opts.path ? opts.path.replaceAll("\\", "/") : null;
  const empty: WorkingDiff = { git: false, staged, path: rel, patch: "", truncated: false };
  if (rel !== null && (rel.startsWith("/") || rel.startsWith("-") || rel.split("/").includes(".."))) throw new Error("invalid path");
  const root = code.root;
  if (!(await inRepo(root))) return empty;
  const args = diffArgs("--patch", ...(staged ? ["--cached"] : []), "--", ...(rel ? [rel] : [])).slice(1); // run() adds --no-pager
  const raw = relativeCombined((await run(root, args)) ?? "", await prefixOf(root));
  const kept = dropIgnored(raw, await aiIgnored(root));
  const max = opts.maxBytes ?? 200_000, truncated = kept.length > max;
  return { git: true, staged, path: rel, patch: truncated ? kept.slice(0, max) : kept, truncated };
}

export interface Stash { ref: string; branch: string; date: string; message: string }

/** Saved stashes, newest first (read-only; nothing is applied or dropped). */
export async function gitStashes(code: CodebaseService, max = 50): Promise<{ git: boolean; stashes: Stash[] }> {
  const root = code.root;
  if (!(await inRepo(root))) return { git: false, stashes: [] };
  const n = Math.min(Math.max(Math.floor(max) || 50, 1), 200);
  const out = (await run(root, ["stash", "list", `-${n}`, "--format=%gd%x09%aI%x09%gs"])) ?? "";
  const stashes = out.split("\n").filter(Boolean).map((l) => {
    const [ref, date, ...rest] = l.split("\t");
    const subject = rest.join("\t");
    const m = /^(?:WIP on|On) ([^:]+): ?(.*)$/.exec(subject);
    return { ref: ref!, branch: m ? m[1]! : "", date: date!, message: m ? m[2]! : subject };
  });
  return { git: true, stashes };
}

// ───────────────────────────── Worktrees ─────────────────────────────

export interface Worktree { path: string; head: string; branch: string | null; bare: boolean; detached: boolean; locked: boolean; prunable: boolean; current: boolean }

/** Parse `git worktree list --porcelain` output: blank-line separated records of `key value` lines. */
export function parseWorktrees(out: string, currentRoot?: string): Worktree[] {
  const list: Worktree[] = [];
  for (const block of out.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trimEnd()).filter(Boolean);
    if (!lines.length) continue;
    const w: Worktree = { path: "", head: "", branch: null, bare: false, detached: false, locked: false, prunable: false, current: false };
    for (const l of lines) {
      const sp = l.indexOf(" ");
      const key = sp < 0 ? l : l.slice(0, sp), val = sp < 0 ? "" : l.slice(sp + 1);
      if (key === "worktree") w.path = val;
      else if (key === "HEAD") w.head = val;
      else if (key === "branch") w.branch = val.replace(/^refs\/heads\//, "");
      else if (key === "bare") w.bare = true;
      else if (key === "detached") w.detached = true;
      else if (key === "locked") w.locked = true;
      else if (key === "prunable") w.prunable = true;
    }
    if (w.path) list.push(w);
  }
  if (currentRoot) {
    const norm = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    const cur = norm(currentRoot);
    for (const w of list) w.current = norm(w.path) === cur;
  }
  return list;
}

/** Linked worktrees of the repo, read-only (Cursor's parallel agents each work in their own worktree). Nothing is added or removed. */
export async function gitWorktrees(code: CodebaseService): Promise<{ git: boolean; worktrees: Worktree[] }> {
  const root = code.root;
  if (!(await inRepo(root))) return { git: false, worktrees: [] };
  const out = (await run(root, ["worktree", "list", "--porcelain"])) ?? "";
  return { git: true, worktrees: parseWorktrees(out, root) };
}

/**
 * Create a linked worktree for a parallel agent run. Writes are confined: the new branch must pass safeRef,
 * and the worktree is always placed in a sibling folder `<repo>-worktrees/<branch with / as ->`, never at a
 * path the caller chooses. Nothing is forced, and an existing folder or branch is refused.
 */
export async function gitWorktreeAdd(code: CodebaseService, opts: { branch: string; base?: string }): Promise<{ path: string; branch: string }> {
  const root = code.root;
  const branch = String(opts.branch ?? "");
  if (!safeRef(branch) || branch.startsWith("-")) throw new Error("branch name is not valid");
  if (opts.base !== undefined && (!safeRef(String(opts.base)) || String(opts.base).startsWith("-"))) throw new Error("base ref is not valid");
  if (!(await inRepo(root))) throw new Error("this project is not a git repository");
  const parent = path.join(path.dirname(root), `${path.basename(root)}-worktrees`);
  const target = path.join(parent, branch.replaceAll("/", "-"));
  if (path.dirname(target) !== parent) throw new Error("worktree path is outside the worktree folder");
  if (existsSync(target)) throw new Error("a folder already exists at that worktree path");
  await mkdir(parent, { recursive: true });
  const args = ["worktree", "add", "-b", branch, target];
  if (opts.base) args.push(String(opts.base));
  const r = await runStrict(root, args);
  if (!r.ok) throw new Error(r.error);
  return { path: target, branch };
}

/**
 * Remove a linked worktree that git lists. The main worktree and the current one are refused, and git's own
 * safety check stays on: a worktree with uncommitted changes is not removed (no --force).
 */
export async function gitWorktreeRemove(code: CodebaseService, worktreePath: string): Promise<{ removed: string }> {
  const root = code.root;
  if (!(await inRepo(root))) throw new Error("this project is not a git repository");
  const listed = parseWorktrees((await run(root, ["worktree", "list", "--porcelain"])) ?? "", root);
  const norm = (p: string) => path.resolve(p).replaceAll("\\", "/").toLowerCase();
  const target = listed.find((w) => norm(w.path) === norm(worktreePath));
  if (!target) throw new Error("that path is not a linked worktree of this repository");
  if (target.current || target === listed[0]) throw new Error("the main or current worktree cannot be removed");
  const r = await runStrict(root, ["worktree", "remove", target.path]);
  if (!r.ok) throw new Error(r.error);
  return { removed: target.path };
}

function runStrict(root: string, args: string[]): Promise<{ ok: true; out: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    execFile("git", ["--no-pager", ...args], { cwd: root, maxBuffer: 4_000_000, timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, error: String(stderr || err.message).trim().split("\n").slice(-1)[0] || "git failed" });
      else resolve({ ok: true, out: String(stdout || "") });
    });
  });
}
