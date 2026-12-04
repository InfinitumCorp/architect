/**
 * Notepads, like Cursor's: named Markdown notes kept with the project (`.architect/notepads/<name>.md`)
 * that any message can bring in with `@notepad:name` — a spec, a checklist, conventions, a prompt
 * you reuse. They live in the project folder, so they travel with it (and with git when committed).
 * `.architect/` is already left out of the file tree, search and @-mention lists.
 */
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const NOTEPAD_DIR = path.join(".architect", "notepads");
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
/** One notepad holds at most this many characters. */
export const NOTEPAD_MAX = 100_000;
/** At most this many notepads per project. */
export const NOTEPAD_LIMIT = 200;

export interface NotepadInfo {
  name: string;
  bytes: number;
  updated: string;
}

export class NotepadError extends Error {
  constructor(public status: 400 | 404 | 409 | 413, message: string) {
    super(message);
  }
}

/** A valid notepad name (letters, digits, - and _), or throws a 400. */
export function notepadName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (!NAME.test(name)) throw new NotepadError(400, "a notepad name is 1-64 letters, digits, - or _, starting with a letter or digit");
  return name;
}

const dirOf = (root: string) => path.join(root, NOTEPAD_DIR);
const fileOf = (root: string, name: string) => path.join(dirOf(root), `${notepadName(name)}.md`);

/** Every notepad in the project, by name. */
export async function listNotepads(root: string): Promise<NotepadInfo[]> {
  const entries = await readdir(dirOf(root), { withFileTypes: true }).catch(() => []);
  const out: NotepadInfo[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    const name = e.name.slice(0, -3);
    if (!NAME.test(name)) continue;
    const s = await stat(path.join(dirOf(root), e.name)).catch(() => undefined);
    if (s) out.push({ name, bytes: s.size, updated: s.mtime.toISOString() });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** One notepad's text, or undefined when there is none by that name. */
export async function readNotepad(root: string, name: string): Promise<string | undefined> {
  return readFile(fileOf(root, name), "utf8").catch(() => undefined);
}

/** Create or replace a notepad. */
export async function writeNotepad(root: string, name: string, content: unknown): Promise<NotepadInfo> {
  const n = notepadName(name);
  if (typeof content !== "string") throw new NotepadError(400, "content must be text");
  if (content.length > NOTEPAD_MAX) throw new NotepadError(413, `a notepad holds at most ${NOTEPAD_MAX} characters`);
  const exists = (await readNotepad(root, n)) !== undefined;
  if (!exists && (await listNotepads(root)).length >= NOTEPAD_LIMIT) throw new NotepadError(409, `at most ${NOTEPAD_LIMIT} notepads per project`);
  await mkdir(dirOf(root), { recursive: true });
  await writeFile(fileOf(root, n), content, "utf8");
  const s = await stat(fileOf(root, n));
  return { name: n, bytes: s.size, updated: s.mtime.toISOString() };
}

/** Delete a notepad. True when one was there. */
export async function deleteNotepad(root: string, name: string): Promise<boolean> {
  const f = fileOf(root, name);
  if ((await stat(f).catch(() => undefined)) === undefined) return false;
  await rm(f, { force: true });
  return true;
}

/** `@notepad:name` mentions in a goal, at most 5 distinct names. */
export function mentionedNotepads(goal: string): string[] {
  const out = new Set<string>();
  for (const m of goal.matchAll(/(?:^|\s)@notepad:([A-Za-z0-9][\w-]{0,63})/g)) out.add(m[1]!);
  return [...out].slice(0, 5);
}
