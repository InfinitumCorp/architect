/**
 * Apply a unified diff to project files, strictly. Used by the terminal's inline diff blocks:
 * the person approves a diff in the transcript, and the server applies it here (checkpointed by
 * the caller). Every hunk must match the file exactly where it claims; a patch that does not fit
 * is refused, never guessed at. Deletions of whole files are refused.
 */

import { posix } from "node:path";

export interface PatchFile {
  path: string;
  /** Null when the diff creates the file (--- /dev/null). */
  before: string | null;
  /** The new content of the file after every hunk is applied. */
  after: string;
}

interface Hunk {
  oldStart: number;
  oldCount: number;
  newCount: number;
  /** The new text's last line has no trailing newline (a "\ No newline" marker followed a + or context line). */
  noEol?: boolean;
  /** The old text's last line has no trailing newline (a "\ No newline" marker followed a - or context line). */
  oldNoEol?: boolean;
  lines: Array<{ op: " " | "-" | "+"; text: string }>;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Path from a ---/+++ header: strips the a/ b/ prefix and any trailing tab-separated timestamp. */
function headerPath(line: string): string {
  let raw = line.slice(4).split("\t")[0].trim();
  // git quotes paths holding non-ASCII or special characters: "a/caf\303\251.txt"
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) raw = unquoteGitPath(raw.slice(1, -1));
  return raw.replace(/^[ab]\//, "");
}

/** Undo git's C-style quoting (\", \\, \n, \t and octal bytes, which together form UTF-8). */
function unquoteGitPath(s: string): string {
  const bytes: number[] = [];
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, "\\": 92 };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const oct = c === "\\" ? /^[0-3][0-7]{2}/.exec(s.slice(i + 1, i + 4)) : null;
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else if (c === "\\" && s[i + 1] in esc) {
      bytes.push(esc[s[i + 1]]);
      i++;
    } else bytes.push(...Buffer.from(c, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Split a unified diff into per-file hunk lists. Throws a readable Error on malformed input. */
export function parsePatch(diff: string): Array<{ path: string; creates: boolean; hunks: Hunk[] }> {
  const lines = String(diff ?? "").replace(/\r\n/g, "\n").split("\n");
  // The empty string after the final newline is not a context line: drop trailing blanks.
  let trimmed = 0;
  while (lines.length && lines[lines.length - 1] === "") {
    lines.pop();
    trimmed++;
  }
  const files: Array<{ path: string; creates: boolean; hunks: Hunk[] }> = [];
  let cur: { path: string; creates: boolean; hunks: Hunk[] } | null = null;
  let hunk: Hunk | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // A removed line whose text starts with "-- " (SQL/Lua comment) reads "--- ..." too; a real file
    // header is always followed by +++ and then a hunk header.
    if (line.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ") && (lines[i + 2] ?? "").startsWith("@@")) {
      const from = headerPath(line);
      const next = lines[i + 1] ?? "";
      const to = headerPath(next);
      if (to === "/dev/null") throw new Error(`deleting ${from} is not supported by an inline patch`);
      cur = { path: to, creates: from === "/dev/null", hunks: [] };
      files.push(cur);
      hunk = null;
      i++;
    } else if (line.startsWith("@@")) {
      const m = HUNK_RE.exec(line);
      if (!m || !cur) throw new Error("a hunk header must follow a file header");
      hunk = { oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newCount: m[4] === undefined ? 1 : Number(m[4]), lines: [] };
      cur.hunks.push(hunk);
    } else if (hunk && (line.startsWith(" ") || line.startsWith("-") || line.startsWith("+"))) {
      hunk.lines.push({ op: line[0] as " " | "-" | "+", text: line.slice(1) });
    } else if (hunk && line.startsWith("\\") && hunk.lines.length) {
      const op = hunk.lines[hunk.lines.length - 1].op;
      if (op !== "-") hunk.noEol = true;
      if (op !== "+") hunk.oldNoEol = true;
    } else if (hunk && line === "") {
      // An empty line is a blank context line (whitespace stripped by an editor) only while the hunk is
      // still short of its header counts; once complete it is just a separator before the next file.
      const o = hunk.lines.filter((l) => l.op !== "+").length;
      const n = hunk.lines.filter((l) => l.op !== "-").length;
      if (o < hunk.oldCount || n < hunk.newCount) hunk.lines.push({ op: " ", text: "" });
    }
  }
  if (!files.length) throw new Error("the patch has no file headers");
  // A hunk shorter than its header claims is a truncated patch; applying it would silently drop
  // changes. Blank context lines at the very end of the text may have been trimmed above: restore them.
  const last = files[files.length - 1].hunks.at(-1);
  const count = (h: Hunk) => ({
    o: h.lines.filter((l) => l.op !== "+").length,
    n: h.lines.filter((l) => l.op !== "-").length,
  });
  trimmed = Math.max(0, trimmed - 1); // the first is just the final newline
  while (last && trimmed-- > 0 && (count(last).o < last.oldCount || count(last).n < last.newCount)) last.lines.push({ op: " ", text: "" });
  for (const f of files)
    for (const h of f.hunks) {
      const { o, n } = count(h);
      if (o !== h.oldCount || n !== h.newCount) throw new Error(`hunk at line ${h.oldStart} does not match its header counts`);
    }
  return files;
}

/** Apply one file's hunks to its current text. Throws when a hunk does not match. */
export function applyHunks(original: string, hunks: Hunk[]): string {
  // The patch text is LF-normalised by parsePatch, so a file that is wholly CRLF would never match
  // line for line: apply on LF and restore CRLF afterwards. Mixed endings are left untouched.
  if (original.includes("\r\n") && !/(^|[^\r])\n/.test(original)) {
    return applyHunks(original.replace(/\r\n/g, "\n"), hunks).replace(/\n/g, "\r\n");
  }
  const src = original === "" ? [] : original.split("\n");
  const out: string[] = [];
  let pos = 0;
  let prevStart = -1;
  for (const h of hunks) {
    // Hunks of a real diff run top to bottom; an out-of-order one is malformed, and searching
    // forward for it would apply it somewhere it never claimed.
    if (h.oldStart <= prevStart) throw new Error(`hunk at line ${h.oldStart} is out of order`);
    prevStart = h.oldStart;
    const oldLines = h.lines.filter((l) => l.op !== "+").map((l) => l.text);
    // A pure insertion has no context to match, so it anchors on its stated line.
    // It must still land inside the file and after the previous hunk, or the patch is malformed.
    const fileLines = src.length && src[src.length - 1] === "" ? src.length - 1 : src.length;
    if (!oldLines.length && (h.oldStart < pos || h.oldStart > fileLines)) throw new Error(`hunk at line ${h.oldStart} does not match the file`);
    const at = oldLines.length ? findMatch(src, oldLines, pos, h.oldStart - 1) : h.oldStart;
    if (at < 0) throw new Error(`hunk at line ${h.oldStart} does not match the file`);
    out.push(...src.slice(pos, at));
    let p = at;
    for (const l of h.lines) {
      if (l.op === "+") out.push(l.text);
      else {
        p++;
        if (l.op === " ") out.push(l.text);
      }
    }
    pos = p;
  }
  const tail = src.slice(pos);
  out.push(...tail);
  const lastHunk = hunks[hunks.length - 1];
  // A created file has no trailing "" element to carry its final newline: add it unless the diff says not to.
  if (original === "" && out.length && !lastHunk.noEol) out.push("");
  else if (original !== "" && lastHunk) {
    // The last hunk reaching the end of the file decides whether the result ends with a newline.
    if (lastHunk.noEol && tail.length === 1 && tail[0] === "") out.pop();
    else if (lastHunk.oldNoEol && !lastHunk.noEol && tail.length === 0 && out.length) out.push("");
  }
  return out.join("\n");
}

/** Where `want` matches at or after `from`; with repeated text, the match nearest the stated line wins. */
function findMatch(src: string[], want: string[], from: number, hint: number): number {
  let best = -1;
  for (let s = from; s + want.length <= src.length; s++) {
    if (want.every((w, k) => src[s + k] === w) && (best < 0 || Math.abs(s - hint) < Math.abs(best - hint))) best = s;
    if (best >= 0 && s > hint) break;
  }
  return best;
}

/** The paths a patch touches, in order, so the caller can read their current text first. */
export function patchPaths(diff: string): string[] {
  return parsePatch(diff).map((f) => f.path);
}

/**
 * Build each file's new content from its current text. `current` maps every path from patchPaths
 * to its present content (null when the file is missing). Nothing is written here.
 */
export function applyPatch(diff: string, current: ReadonlyMap<string, string | null>): PatchFile[] {
  const parsed = parsePatch(diff);
  const seen = new Set<string>();
  for (const f of parsed) {
    // Each entry is applied to the file's current text, so a repeated path would silently drop the
    // earlier entry's changes when written. Refuse it.
    // "./a.ts", "a.ts" and "dir/../a.ts" are one file, so compare normalised paths.
    const key = posix.normalize(f.path.replace(/\\/g, "/"));
    if (seen.has(key)) throw new Error(`${f.path} appears more than once in the patch`);
    seen.add(key);
  }
  return parsed.map((f) => {
    const before = current.get(f.path) ?? null;
    if (!f.creates && before === null) throw new Error(`${f.path} does not exist`);
    if (f.creates && before !== null) throw new Error(`${f.path} already exists`);
    return { path: f.path, before, after: applyHunks(before ?? "", f.hunks) };
  });
}
