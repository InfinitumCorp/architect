/**
 * Docs, like Cursor's @Docs: named documentation sources kept with the project
 * (`.architect/docs.json`), brought into any message with `@docs:name`. Each entry is a start URL
 * plus up to two more pages of the same docs. The pages are read with the @Link reader (public hosts
 * only, every redirect re-checked, 1 MB read) and attached as untrusted page text.
 *
 * Managed at /v1/code/docs: GET lists, PUT /v1/code/docs/<name> { url, pages? } saves, DELETE removes.
 */
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { staysInside } from "./fs-safe.js";

export const DOCS_FILE = path.join(".architect", "docs.json");
const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
/** At most this many docs entries per project. */
export const DOCS_LIMIT = 100;
/** Extra pages per entry, besides the start URL. */
export const DOCS_EXTRA_PAGES = 2;

export interface DocsEntry {
  name: string;
  url: string;
  pages: string[];
}

export class DocsError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

export function docsName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (!NAME.test(name)) throw new DocsError(400, "a docs name is 1-64 letters, digits, ., - or _, starting with a letter or digit");
  return name;
}

function httpUrl(raw: unknown, what: string): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new DocsError(400, `${what} must be an http(s) URL`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new DocsError(400, `${what} must be an http(s) URL`);
  if (u.username || u.password) throw new DocsError(400, `${what} must not carry a user name or password`);
  u.hash = "";
  return u.toString();
}

const fileOf = (root: string) => path.join(root, DOCS_FILE);

/** False when docs.json is a symlink or `.architect` leads out of the project. */
async function ownFile(root: string): Promise<boolean> {
  if (!(await staysInside(root, fileOf(root)).catch(() => false))) return false;
  return !(await lstat(fileOf(root)).catch(() => undefined))?.isSymbolicLink();
}

/** Every docs entry in the project, by name. */
export async function listDocs(root: string): Promise<DocsEntry[]> {
  let parsed: unknown;
  if (!(await ownFile(root))) return [];
  try {
    parsed = JSON.parse(await readFile(fileOf(root), "utf8"));
  } catch {
    return [];
  }
  const docs = (parsed as { docs?: unknown })?.docs;
  if (!Array.isArray(docs)) return [];
  const out: DocsEntry[] = [];
  for (const d of docs as DocsEntry[]) {
    if (!d || typeof d.name !== "string" || !NAME.test(d.name) || typeof d.url !== "string") continue;
    out.push({ name: d.name, url: d.url, pages: Array.isArray(d.pages) ? d.pages.filter((p) => typeof p === "string").slice(0, DOCS_EXTRA_PAGES) : [] });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function save(root: string, docs: DocsEntry[]): Promise<void> {
  if (!(await ownFile(root))) throw new DocsError(400, ".architect/docs.json is a link, so it is not written");
  await mkdir(path.dirname(fileOf(root)), { recursive: true });
  await writeFile(fileOf(root), JSON.stringify({ version: 1, docs }, null, 2), "utf8");
}

export async function getDocs(root: string, name: string): Promise<DocsEntry | undefined> {
  const n = name.toLowerCase();
  return (await listDocs(root)).find((d) => d.name.toLowerCase() === n);
}

/** Create or replace a docs entry. */
export async function saveDocs(root: string, name: string, input: { url?: unknown; pages?: unknown }): Promise<DocsEntry> {
  const n = docsName(name);
  const url = httpUrl(input?.url, "url");
  const rawPages = input?.pages === undefined ? [] : input.pages;
  if (!Array.isArray(rawPages)) throw new DocsError(400, "pages must be a list of URLs");
  if (rawPages.length > DOCS_EXTRA_PAGES) throw new DocsError(400, `at most ${DOCS_EXTRA_PAGES} extra pages per docs entry`);
  const pages = [...new Set(rawPages.map((p, i) => httpUrl(p, `pages[${i}]`)))].filter((p) => p !== url);
  const all = await listDocs(root);
  const rest = all.filter((d) => d.name.toLowerCase() !== n.toLowerCase());
  if (rest.length === all.length && all.length >= DOCS_LIMIT) throw new DocsError(409, `at most ${DOCS_LIMIT} docs entries per project`);
  const entry: DocsEntry = { name: n, url, pages };
  await save(root, [...rest, entry]);
  return entry;
}

/** Remove a docs entry. True when one was there. */
export async function deleteDocs(root: string, name: string): Promise<boolean> {
  const all = await listDocs(root);
  const rest = all.filter((d) => d.name.toLowerCase() !== name.toLowerCase());
  if (rest.length === all.length) return false;
  await save(root, rest);
  return true;
}

/** `@docs:name` mentions in a goal, at most 3 distinct names. */
export function mentionedDocs(goal: string): string[] {
  const out = new Set<string>();
  for (const m of goal.matchAll(/(?:^|\s)@docs:([A-Za-z0-9][\w.-]{0,63})/g)) out.add(m[1]!.replace(/[.]+$/, ""));
  return [...out].slice(0, 3);
}
