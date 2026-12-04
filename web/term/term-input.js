// Pure input logic for the ARCHITECT terminal view (no DOM, no network).
// Used by web/index.html and unit-tested in test/term-input.test.ts.

/** Slash commands the terminal understands. `args` is a usage hint only. */
export const SLASH_COMMANDS = [
  { name: "help", args: "", hint: "Show commands and keys" },
  { name: "clear", args: "", hint: "Clear the transcript (keeps the session)" },
  { name: "model", args: "[id]", hint: "Show or pick the model" },
  { name: "compact", args: "", hint: "Summarize the conversation to free context" },
  { name: "resume", args: "[session]", hint: "Resume a saved session" },
  { name: "init", args: "", hint: "Write an ARCHITECT.md project brief" },
  { name: "memory", args: "[note]", hint: "Show or add a note kept for this project" },
  { name: "permissions", args: "[mode]", hint: "Show or set the permission mode" },
  { name: "exit", args: "", hint: "Leave the terminal view" },
];

const SLASH_RE = /^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/i;
const MENTION_RE = /(?:^|\s)@([^\s@]+)/g;

/**
 * Classify one line the person typed.
 *   { kind: "empty" }
 *   { kind: "slash", name, args, known }        /model gpt-5   (known: is it a listed command?)
 *   { kind: "shell", command }                  !git status
 *   { kind: "text", text, files }               plain message; files = @mentions in order, de-duplicated
 */
export function parseInput(line) {
  const raw = String(line ?? "").replace(/\s+$/, "");
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty" };
  if (trimmed.startsWith("!")) {
    const command = trimmed.slice(1).trim();
    return command ? { kind: "shell", command } : { kind: "empty" };
  }
  if (trimmed.startsWith("/")) {
    const m = SLASH_RE.exec(trimmed);
    if (m) {
      const name = m[1].toLowerCase();
      const args = (m[2] ?? "").trim();
      const known = SLASH_COMMANDS.some((c) => c.name === name);
      return { kind: "slash", name, args, known };
    }
  }
  const files = [];
  for (const m of trimmed.matchAll(MENTION_RE)) {
    const p = m[1].replace(/[.,;:!?)]+$/, "");
    if (p && !files.includes(p)) files.push(p);
  }
  return { kind: "text", text: trimmed, files };
}

/** Slash commands whose name starts with what was typed after "/" (completion list). */
export function completeSlash(partial) {
  const p = String(partial ?? "").replace(/^\//, "").toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(p));
}

/** Project file completion for an @mention: prefix matches first, then substring matches; max 8. */
export function completeFile(partial, files, max = 8) {
  const p = String(partial ?? "").toLowerCase();
  const list = Array.isArray(files) ? files : [];
  const starts = list.filter((f) => f.toLowerCase().startsWith(p));
  const contains = list.filter((f) => !starts.includes(f) && f.toLowerCase().includes(p));
  return [...starts, ...contains].slice(0, max);
}

/** The @mention being typed at the end of the line, or null. */
export function activeMention(line) {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(String(line ?? ""));
  return m ? m[1] : null;
}

/**
 * Up/down arrow history, like a shell. Consecutive duplicates and blank lines are not kept.
 * `up(draft)` remembers what was being typed so `down()` back past the newest entry restores it.
 */
export class InputHistory {
  constructor(max = 200) {
    this.max = max;
    this.items = [];
    this.index = -1;
    this.draft = "";
  }
  push(line) {
    const s = String(line ?? "").trim();
    if (!s) return;
    if (this.items[this.items.length - 1] !== s) this.items.push(s);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
    this.index = -1;
  }
  up(current = "") {
    if (!this.items.length) return current;
    if (this.index === -1) {
      this.draft = current;
      this.index = this.items.length - 1;
    } else if (this.index > 0) {
      this.index -= 1;
    }
    return this.items[this.index];
  }
  down() {
    if (this.index === -1) return this.draft;
    if (this.index < this.items.length - 1) {
      this.index += 1;
      return this.items[this.index];
    }
    this.index = -1;
    return this.draft;
  }
  reset() {
    this.index = -1;
    this.draft = "";
  }
}
