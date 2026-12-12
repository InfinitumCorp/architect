/**
 * The codebase surface behind Architect's coding IDE — a file tree, file reads and writes,
 * and AI-assisted edits (inline edit and multi-file composer) that return a proposed change
 * for a person to accept or reject, like Cursor and Codex. Node only: it works on the project
 * folder the server was opened on, so it never ships to the cloud Worker (which has no folder).
 *
 * Nothing here writes until a person accepts: `proposeEdit` and `proposeComposer` return the
 * before/after and a diff; the web app shows the diff and only then calls back to write.
 */
import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { Brain } from "./brain.js";
import { lineDiff } from "./instruments/diff.js";
import { InputError, truncate } from "./policy.js";
import { RULE_FILES, toCrlf, usesCrlf } from "./instruments/workspace.js";
import { loadRules, rulesPrompt } from "./project-rules.js";
import { aiIgnored } from "./ignore.js";
import { diffArgs } from "./git-diff.js";
import { confinedPath } from "./fs-safe.js";

const SKIP = new Set([
  ".git", "node_modules", ".architect", "dist", "build", ".next", ".turbo",
  ".cache", "coverage", "__pycache__", ".venv", "venv", "target", ".idea",
]);
const MAX_FILE = 2_000_000;
/** A regex search gives up after this long, and looks at most this many files. */
const REGEX_SEARCH_MS = 10_000;
const MAX_REGEX_FILES = 50_000;

/** The worker behind regex search: reads each file and tests its lines, in its own thread. */
const REGEX_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { files, source, flags, max } = workerData;
const re = new RegExp(source, flags);
const hits = [];
for (const file of files) {
  if (hits.length >= max) break;
  let buf;
  try { buf = readFileSync(file); } catch { continue; }
  if (buf.includes(0)) continue;
  const lines = buf.toString("utf8").split("\\n");
  for (let i = 0; i < lines.length && hits.length < max; i++) {
    if (re.test(lines[i])) hits.push({ file, line: i + 1, text: lines[i].trim().slice(0, 240) });
  }
}
parentPort.postMessage(hits);
`;

/** Runs a person's regex over files in a worker thread that is stopped at the deadline. */
function regexSearch(
  files: string[], source: string, flags: string, max: number, timeoutMs: number,
): Promise<Array<{ file: string; line: number; text: string }>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(REGEX_WORKER, { eval: true, workerData: { files, source, flags, max } });
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new InputError("the search pattern took too long; make it more specific"))),
      timeoutMs,
    );
    worker.once("message", (hits) => finish(() => resolve(hits)));
    worker.once("error", (err) => finish(() => reject(err)));
    worker.once("exit", () => finish(() => resolve([])));
  });
}
const MAX_READ = 400_000;
/** The largest files a model is shown whole. It rewrites whole files, so it must never see only part of one. */
const MAX_INLINE_EDIT = 120_000;
const MAX_CONTEXT_FILE = 60_000;

export interface TreeNode {
  name: string;
  path: string;
  type: "file" | "dir";
  children?: TreeNode[];
}

export interface FileContents {
  path: string;
  content: string;
  truncated: boolean;
  /** CRLF when the file on disk uses Windows line endings. */
  eol: "lf" | "crlf";
  bytes: number;
}

export interface EditProposal {
  path: string;
  before: string;
  after: string;
  diff: string;
  /** How the model summarised the change, for the review card. */
  note: string;
  /** Files the composer touched, when more than one. */
  files?: Array<{ path: string; before: string; after: string; diff: string }>;
}

/** The single tool the inline/composer model must call: it returns the whole new file. */
const WRITE_TOOL = {
  name: "write_file",
  description:
    "Write the complete new contents of a file. Always provide the entire file, not a fragment. " +
    "Call it once per file you change. Preserve the existing style, imports and indentation.",
  input_schema: {
    type: "object" as const,
    properties: {
      path: { type: "string", description: "Workspace-relative path of the file to write" },
      content: { type: "string", description: "The entire new file contents" },
    },
    required: ["path", "content"],
  },
};
const NOTE_TOOL = {
  name: "explain",
  description: "One sentence describing the change you made, for the person reviewing the diff.",
  input_schema: {
    type: "object" as const,
    properties: { note: { type: "string" } },
    required: ["note"],
  },
};

export interface CodebaseOptions {
  /** The model for AI edits. Without one, read/write work but proposeEdit/Composer throw. */
  brain?: Brain;
  /** Pick the brain for a person's model choice ("auto" or a model id). */
  brainFor?: (choice?: string) => Brain;
}

/** New (untracked) files shown in a diff, and the largest shown as text. */
const MAX_NEW_FILES = 200;
const MAX_NEW_FILE_BYTES = 512 * 1024;

export class CodebaseService {
  readonly root: string;
  constructor(root: string, private opts: CodebaseOptions = {}) {
    this.root = path.resolve(root);
  }

  /** Resolve a model/person-supplied path and refuse anything outside the project, incl. via symlink. */
  async resolve(p: string): Promise<string> {
    const rootReal = await realpath(this.root).catch(() => this.root);
    return confinedPath(this.root, p, "project", rootReal);
  }

  rel(full: string): string {
    return path.relative(this.root, full).replace(/\\/g, "/");
  }

  /**
   * The working-tree changes versus the last commit (HEAD), as a unified diff — for a single
   * path, or the whole project when no path is given. New files git does not track yet are
   * included as additions (untracked files are changes too). Read-only: git runs via execFile,
   * never a shell. Returns `git: false` with an empty diff when the folder is not a git
   * repository or has no commits yet, so the UI can say "no git history" instead of erroring.
   * `truncated` is set when git's output was cut off (too large or too slow).
   */
  async diff(relPath?: string): Promise<{ diff: string; path: string | null; git: boolean; truncated?: boolean }> {
    const target = relPath ? this.rel(await this.resolve(relPath)) : null;
    const args = diffArgs("HEAD");
    if (target) args.push("--", target);
    const git = (argv: string[]) =>
      new Promise<{ out: string; err: Error | null }>((resolve) => {
        execFile("git", argv, { cwd: this.root, maxBuffer: 16_000_000, timeout: 30_000, windowsHide: true }, (err, stdout) =>
          resolve({ out: String(stdout || ""), err }),
        );
      });
    const tracked = await git(args);
    if (tracked.err && !tracked.out) return { diff: "", path: target, git: false };
    let diff = tracked.out;
    let truncated = !!tracked.err;
    const untracked = await git(["ls-files", "--others", "--exclude-standard", "-z", ...(target ? ["--", target] : [])]);
    if (!untracked.err) {
      // Architect's own data (checkpoints of earlier contents) is never a change to the project.
      const names = untracked.out.split("\0").filter((n) => n && !n.replace(/\\/g, "/").split("/").includes(".architect"));
      if (names.length > MAX_NEW_FILES) truncated = true;
      for (const name of names.slice(0, MAX_NEW_FILES)) diff += await this.newFileDiff(name);
    }
    return { diff, path: target, git: true, ...(truncated ? { truncated } : {}) };
  }

  /** A git-style diff adding one untracked file (relative to the project, as git ls-files gives it). */
  private async newFileDiff(rel: string): Promise<string> {
    const name = rel.replace(/\\/g, "/");
    const head = `diff --git a/${name} b/${name}\nnew file mode 100644\n`;
    let data: Buffer;
    try {
      data = await readFile(await this.resolve(name));
    } catch {
      return ""; // gone since git listed it, or not readable
    }
    if (data.length > MAX_NEW_FILE_BYTES || !isUtf8(data) || data.includes(0)) return `${head}Binary files /dev/null and b/${name} differ\n`;
    const text = data.toString("utf8");
    if (!text) return head;
    const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
    const noEol = /\n$/.test(text) ? "" : "\\ No newline at end of file\n";
    return `${head}--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n${noEol}`;
  }

  /** The file/folder tree under a path, folders first, dependency and build dirs skipped. */
  async tree(relPath = "", depth = 2): Promise<TreeNode[]> {
    const dir = await this.resolve(relPath || ".");
    return this.listDir(dir, depth);
  }

  private async listDir(dir: string, depth: number): Promise<TreeNode[]> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const nodes: TreeNode[] = [];
    for (const e of entries) {
      if (e.name.startsWith(".") && e.name !== ".github" && e.name !== ".vscode") {
        if (SKIP.has(e.name)) continue;
      }
      if (SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = this.rel(full);
      if (e.isDirectory()) {
        const node: TreeNode = { name: e.name, path: rel, type: "dir" };
        if (depth > 1) node.children = await this.listDir(full, depth - 1);
        nodes.push(node);
      } else if (e.isFile()) {
        nodes.push({ name: e.name, path: rel, type: "file" });
      }
    }
    nodes.sort((a, b) =>
      a.type !== b.type ? (a.type === "dir" ? -1 : 1) : a.name.localeCompare(b.name),
    );
    return nodes;
  }

  /**
   * Search file contents across the project (find in files), like Cursor's Cmd-Shift-F. Returns
   * file:line matches with the matching line's text. Dependency and build folders are skipped.
   */
  async search(query: string, opts: { regex?: boolean; max?: number; ignoreCase?: boolean; timeoutMs?: number } = {}): Promise<Array<{ path: string; line: number; text: string }>> {
    const max = Math.min(Math.max(opts.max ?? 200, 1), 1000);
    const q = String(query ?? "");
    if (!q) return [];
    let re: RegExp;
    const flags = opts.ignoreCase === false ? "" : "i";
    try {
      re = new RegExp(opts.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    } catch {
      throw new InputError("invalid search pattern");
    }
    const hits: Array<{ path: string; line: number; text: string }> = [];
    // A pattern a person typed may backtrack for minutes on one line ("(a+)+$"); it runs in a worker
    // with a deadline so it can never freeze the server. Plain text is escaped and cannot.
    const files: string[] | undefined = opts.regex ? [] : undefined;
    const ignored = await aiIgnored(this.root);
    const walk = async (dir: string): Promise<void> => {
      if (hits.length >= max) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (hits.length >= max) return;
        if (SKIP.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (ignored(this.rel(full), e.isDirectory())) continue;
        if (e.isDirectory()) {
          await walk(full);
        } else if (e.isFile()) {
          const info = await stat(full).catch(() => null);
          if (!info || info.size > 1_000_000) continue;
          if (files) {
            if (files.length < MAX_REGEX_FILES) files.push(full);
            continue;
          }
          const buf = await readFile(full).catch(() => null);
          if (!buf || buf.includes(0)) continue;
          const lines = buf.toString("utf8").split("\n");
          for (let i = 0; i < lines.length && hits.length < max; i++) {
            if (re.test(lines[i]!)) hits.push({ path: this.rel(full), line: i + 1, text: lines[i]!.trim().slice(0, 240) });
          }
        }
      }
    };
    await walk(this.root);
    if (files) {
      const found = await regexSearch(files, re.source, re.flags, max, opts.timeoutMs ?? REGEX_SEARCH_MS);
      return found.map((h) => ({ path: this.rel(h.file), line: h.line, text: h.text }));
    }
    return hits;
  }

  /** Read a text file for the editor. Binary and oversized files are refused. */
  async read(relPath: string): Promise<FileContents> {
    const full = await this.resolve(relPath);
    const info = await stat(full);
    if (!info.isFile()) throw new Error(`${relPath} is not a file`);
    if (info.size > MAX_FILE) throw new Error(`${relPath} is larger than 2 MB`);
    const buf = await readFile(full);
    if (buf.includes(0)) throw new Error(`${relPath} is a binary file`);
    const text = buf.toString("utf8");
    return {
      path: this.rel(full),
      content: truncate(text, MAX_READ),
      truncated: text.length > MAX_READ,
      eol: usesCrlf(text) ? "crlf" : "lf",
      bytes: info.size,
    };
  }

  /** Write a file the person edited in the editor or accepted from a proposal. Returns the diff. */
  async write(relPath: string, content: string): Promise<{ path: string; diff: string; bytes: number }> {
    const full = await this.resolve(relPath);
    await mkdir(path.dirname(full), { recursive: true });
    const existing = await readFile(full).catch(() => undefined);
    // The editor was shown a lossy decoding; saving that would destroy the file's real bytes.
    if (existing && !isUtf8(existing)) throw new InputError(`${relPath} is not UTF-8 text, so saving would corrupt it`);
    const before = existing?.toString("utf8") ?? "";
    // The editor was given only the start of a large file: saving that back would delete the rest.
    if (before.length > MAX_READ && /\n…\[truncated \d+ chars\]/.test(content)) {
      throw new Error(`${relPath} is larger than the editor can load, so saving would cut it off`);
    }
    // Editors and models write \n; keep a file's CRLF endings so only real changes show.
    const out = usesCrlf(before) ? toCrlf(content) : content;
    await writeFile(full, out, "utf8");
    return { path: this.rel(full), diff: lineDiff(before, out, this.rel(full)), bytes: Buffer.byteLength(out) };
  }

  /** Delete a file inside the project (used by the composer when it removes a file). */
  async remove(relPath: string): Promise<void> {
    const full = await this.resolve(relPath);
    await rm(full, { force: true });
  }

  /**
   * Standing project rules for an edit to these files: the root rule files (AGENTS.md, CLAUDE.md,
   * .cursorrules…) and the .cursor/rules / .architect/rules entries that always apply or whose globs
   * match. Empty when the project has none. Ends with a blank line so it can prefix a prompt.
   */
  async rulesFor(paths: readonly string[]): Promise<string> {
    const parts: string[] = [];
    for (const name of RULE_FILES) {
      const text = await readFile(path.join(this.root, name), "utf8").catch(() => "");
      if (text.trim()) parts.push(`--- ${name} ---\n${truncate(text.trim(), 6_000)}`);
    }
    const scoped = rulesPrompt(await loadRules(this.root).catch(() => []), paths.map((p) => p.replace(/\\/g, "/")), { listOthers: false });
    if (scoped) parts.push(scoped);
    return parts.length ? `Project rules (standing instructions from the project; follow them):\n${parts.join("\n\n")}\n\n` : "";
  }

  /** Refuse to send a file listed in .architectignore / .cursorignore to a model. */
  async assertAiAllowed(rel: string): Promise<void> {
    if ((await aiIgnored(this.root))(rel)) throw new Error(`${rel} is excluded from AI by the project's ignore file`);
  }

  private brainOf(model?: string): Brain {
    const b = this.opts.brainFor ? this.opts.brainFor(model) : this.opts.brain;
    if (!b) throw new Error("no AI model is configured for code edits");
    return b;
  }

  /**
   * Inline edit, like Cursor's Cmd-K: rewrite one file (or a selected region) to follow an
   * instruction. Returns the proposed file and a diff without writing anything.
   */
  async proposeEdit(args: {
    path: string;
    instruction: string;
    selection?: { start: number; end: number };
    model?: string;
  }): Promise<EditProposal> {
    const full = await this.resolve(args.path);
    const rel = this.rel(full);
    await this.assertAiAllowed(rel);
    const before = await readFile(full, "utf8").catch(() => "");
    if (before.length > MAX_INLINE_EDIT) {
      throw new Error(`${rel} is larger than ${MAX_INLINE_EDIT / 1000}k characters, too large for an AI rewrite`);
    }
    const brain = this.brainOf(args.model);
    const region =
      args.selection && args.selection.end > args.selection.start
        ? `\n\nThe person selected characters ${args.selection.start}–${args.selection.end}:\n"""\n${before.slice(args.selection.start, args.selection.end)}\n"""\nFocus the change there, but return the whole file.`
        : "";
    const system = INLINE_SYSTEM;
    const user = `${await this.rulesFor([rel])}File: ${rel}\n\nCurrent contents:\n\`\`\`\n${before}\n\`\`\`${region}\n\nInstruction: ${args.instruction}\n\nCall write_file once with the complete updated file, then explain the change.`;
    const { after, note } = await this.runEdit(brain, system, user, rel, before);
    return { path: rel, before, after, diff: lineDiff(before, after, rel), note };
  }

  /**
   * Composer, like Cursor's multi-file edit: the model may change several files to carry out a
   * task. Returns every proposed file and its diff without writing anything.
   */
  async proposeComposer(args: {
    instruction: string;
    context: string[];
    model?: string;
  }): Promise<EditProposal> {
    const brain = this.brainOf(args.model);
    const ctxParts: string[] = [];
    const ignored = await aiIgnored(this.root);
    for (const rel of args.context.slice(0, 20)) {
      const full = await this.resolve(rel).catch(() => null);
      if (!full || ignored(this.rel(full))) continue;
      const text = await readFile(full, "utf8").catch(() => null);
      if (text === null || text.includes("\0")) continue;
      ctxParts.push(`--- ${this.rel(full)} ---\n${truncate(text, MAX_CONTEXT_FILE)}`);
    }
    const system = COMPOSER_SYSTEM;
    const user = `${await this.rulesFor(args.context)}Task: ${args.instruction}\n\n${ctxParts.length ? `Relevant files:\n\n${ctxParts.join("\n\n")}` : "No files were attached; create what is needed."}\n\nCall write_file once per file you change (whole file each time), then explain the change in one sentence.`;
    const files = await this.runComposer(brain, system, user);
    if (!files.length) throw new Error("the model proposed no file changes");
    const withDiffs = await Promise.all(
      files.map(async (f) => {
        const full = await this.resolve(f.path);
        const before = await readFile(full, "utf8").catch(() => "");
        if (before.length > MAX_CONTEXT_FILE) {
          throw new Error(`${this.rel(full)} is larger than ${MAX_CONTEXT_FILE / 1000}k characters, too large for an AI rewrite`);
        }
        return { path: this.rel(full), before, after: f.content, diff: lineDiff(before, f.content, this.rel(full)) };
      }),
    );
    const primary = withDiffs[0]!;
    return {
      path: primary.path,
      before: primary.before,
      after: primary.after,
      diff: withDiffs.map((f) => f.diff).join("\n\n"),
      note: files.note,
      files: withDiffs,
    };
  }

  /** One focused turn that must call write_file for a single file, then explain. */
  private async runEdit(
    brain: Brain,
    system: string,
    user: string,
    rel: string,
    before: string,
  ): Promise<{ after: string; note: string }> {
    const res = await brain.turn({
      system,
      tools: [WRITE_TOOL, NOTE_TOOL],
      messages: [{ role: "user", content: user }],
    });
    let after: string | undefined;
    let note = "Edited the file.";
    for (const block of res.content) {
      if (block.type === "tool_use" && block.name === "write_file") {
        const input = block.input as { content?: unknown };
        if (typeof input.content === "string") after = input.content;
      } else if (block.type === "tool_use" && block.name === "explain") {
        const input = block.input as { note?: unknown };
        if (typeof input.note === "string") note = input.note;
      }
    }
    if (after === undefined) {
      // Fall back to a fenced block if the model answered in text.
      const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
      after = fencedBlocks(text)[0]?.body;
    }
    if (after === undefined) throw new Error("the model did not return a new version of the file");
    if (after === before) throw new Error("the model made no change");
    return { after, note };
  }

  /** One turn that may call write_file several times, then explain. */
  private async runComposer(
    brain: Brain,
    system: string,
    user: string,
  ): Promise<Array<{ path: string; content: string }> & { note: string }> {
    const res = await brain.turn({
      system,
      tools: [WRITE_TOOL, NOTE_TOOL],
      messages: [{ role: "user", content: user }],
    });
    const files: Array<{ path: string; content: string }> = [];
    let note = "Applied the change across files.";
    let text = "";
    for (const block of res.content) {
      if (block.type === "tool_use" && block.name === "write_file") {
        const input = block.input as { path?: unknown; content?: unknown };
        if (typeof input.path === "string" && typeof input.content === "string") {
          files.push({ path: input.path, content: input.content });
        }
      } else if (block.type === "tool_use" && block.name === "explain") {
        const input = block.input as { note?: unknown };
        if (typeof input.note === "string") note = input.note;
      } else if (block.type === "text") {
        text += (block as { text: string }).text + "\n";
      }
    }
    // Weak models sometimes answer in prose instead of calling write_file. Parse fenced file blocks.
    if (!files.length && text) files.push(...parseFileBlocks(text));
    return Object.assign(files, { note });
  }
}

/**
 * The fenced blocks in a model's reply. A fence ends only on a line of its own, and a block that
 * contains blocks (a README with ```bash examples) is not cut off at the first inner fence.
 * A block that never closes is left out: it is half a file.
 */
function fencedBlocks(text: string): Array<{ info: string; body: string; index: number; end: number }> {
  const out: Array<{ info: string; body: string; index: number; end: number }> = [];
  let open: { ticks: number; info: string; index: number; from: number; depth: number } | undefined;
  let at = 0;
  for (const line of text.split("\n")) {
    const next = at + line.length + 1;
    const fence = /^\s*(`{3,})(.*?)\s*$/.exec(line);
    if (!open) {
      if (fence) open = { ticks: fence[1]!.length, info: fence[2]!.trim(), index: at, from: next, depth: 0 };
    } else if (fence && fence[1]!.length >= open.ticks) {
      if (fence[2]!.trim()) open.depth++;
      else if (open.depth) open.depth--;
      else {
        out.push({ info: open.info, body: text.slice(open.from, at), index: open.index, end: Math.min(next, text.length) });
        open = undefined;
      }
    }
    at = next;
  }
  return out;
}

/**
 * Parse fenced code blocks with a file path, for models that answer the composer in prose instead of
 * calling write_file. Supports a path on the fence info string (```ts src/a.ts), a path on the line
 * just before the fence (File: src/a.ts, **src/a.ts**, ### src/a.ts), or a leading path comment
 * (// src/a.ts, # src/a.ts) on the first line of the block.
 */
export function parseFileBlocks(text: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  const pathRe = /^[\w./-]+\.[A-Za-z0-9]+$/;
  const clean = (s: string) =>
    s.trim().replace(/^[*#>\s`]+/, "").replace(/[*`:]+$/, "").replace(/^(?:file|path)\s*:?\s*/i, "").trim();
  let lastIndex = 0;
  for (const m of fencedBlocks(text)) {
    const info = m.info;
    let body = m.body;
    let p = "";
    // 1) path on the fence info string, after the language, e.g. ```ts src/a.ts
    const infoParts = info.split(/\s+/).filter(Boolean);
    for (const part of infoParts) {
      const c = clean(part.replace(/^title=/, ""));
      if (pathRe.test(c)) { p = c; break; }
    }
    // 2) a path on the line just before the fence
    if (!p) {
      const before = text.slice(lastIndex, m.index).split("\n").map((l) => l.trim()).filter(Boolean);
      const cand = clean(before[before.length - 1] ?? "");
      if (pathRe.test(cand)) p = cand;
    }
    // 3) a leading path comment on the first body line
    if (!p) {
      const first = body.split("\n")[0]!.trim();
      const c = clean(first.replace(/^(?:\/\/|#|<!--|\/\*)\s*/, "").replace(/\s*(?:-->|\*\/)\s*$/, ""));
      if (pathRe.test(c)) { p = c; body = body.split("\n").slice(1).join("\n"); }
    }
    lastIndex = m.end;
    if (p) out.push({ path: p, content: body.replace(/\n$/, "") + "\n" });
  }
  return out;
}

const INLINE_SYSTEM =
  "You are Architect's inline code editor, Infinitum's coding agent. You rewrite one file to carry out a precise instruction. " +
  "Return the COMPLETE updated file via the write_file tool — never a fragment, never a diff. Preserve the file's existing style, imports, " +
  "formatting and indentation. Make the smallest change that satisfies the instruction. Do not add commentary inside the code. " +
  "Then call explain with one sentence describing what you changed.";

const COMPOSER_SYSTEM =
  "You are Architect's composer, Infinitum's multi-file coding agent, like Cursor's composer and Codex. You carry out a coding task that may " +
  "touch several files. For each file you change, call write_file with the file's path and its COMPLETE new contents — never a fragment or a diff. " +
  "Create new files when needed. Keep each file consistent with the project's existing style and conventions. Then call explain with one sentence " +
  "summarising the change. Do not run commands or tests here; the person reviews your diff and Architect can verify afterwards.";
