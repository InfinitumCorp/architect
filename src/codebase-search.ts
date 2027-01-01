/**
 * Codebase retrieval, like Cursor's @Codebase: find the passages of the project most relevant to a
 * question, without a vector database or a paid embedding API.
 *
 * Files are cut into overlapping windows of lines and ranked with BM25 over identifier-aware tokens
 * (`parseUserToken` and `parse_user_token` both yield "parse", "user", "token"), with a bonus when
 * a query word names the file. `.conductorignore` / `.cursorignore` paths never enter the index, and
 * dependency and build folders, binary files and very large files are skipped.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { aiIgnored } from "./ignore.js";

export interface CodebaseHit {
  path: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  score: number;
  text: string;
}

export interface CodebaseSearchOptions {
  /** Most passages to return (1–50, default 8). */
  max?: number;
  /** Lines per passage (default 40); passages overlap by a quarter. */
  window?: number;
  /** Stop indexing after this many files (default 4000). */
  maxFiles?: number;
}

const SKIP = new Set([".git", "node_modules", ".conductor", ".architect", "dist", "build", ".next", ".turbo", ".cache", "coverage", "__pycache__", ".venv", "venv", "target", ".idea", ".gradle", "vendor"]);
const MAX_BYTES = 400_000;
/** Extensions worth indexing; anything else is skipped as data, media or binary. */
const TEXT_EXT = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py", ".go", ".rs", ".java", ".kt", ".kts", ".cs", ".rb", ".php",
  ".swift", ".c", ".h", ".cc", ".cpp", ".hpp", ".m", ".mm", ".scala", ".sh", ".bash", ".ps1", ".sql", ".html", ".css", ".scss",
  ".vue", ".svelte", ".md", ".mdx", ".txt", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".xml", ".gradle", ".proto", ".graphql",
  ".dart", ".lua", ".r", ".ex", ".exs", ".erl", ".hs", ".clj", ".zig", ".tf",
]);
const TEXT_NAMES = new Set(["Dockerfile", "Makefile", "Procfile", "Gemfile", "Rakefile", "README", "LICENSE"]);
const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are", "be", "it", "this", "that", "with", "as", "at", "by",
  "from", "how", "what", "where", "which", "who", "why", "when", "does", "do", "did", "can", "could", "should", "would", "i", "we",
  "you", "my", "our", "me", "us", "find", "show", "explain", "about", "code", "codebase", "please", "there", "any", "all", "get",
]);

/** Identifier-aware tokens: splits camelCase, PascalCase, snake_case, kebab-case and digits; lower-cased. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const word of text.match(/[A-Za-z0-9]+/g) ?? []) {
    const parts = word.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" ");
    for (const p of parts) {
      const t = p.toLowerCase();
      if (t.length > 1 && t.length <= 40) out.push(t);
    }
    // Keep the whole identifier too, so an exact name scores above its parts.
    if (parts.length > 1 && word.length <= 60) out.push(word.toLowerCase());
  }
  return out;
}

/** The query's distinct search terms, stop words removed. */
export function queryTerms(query: string): string[] {
  return [...new Set(tokenize(query).filter((t) => !STOP.has(t)))].slice(0, 32);
}

function indexable(name: string): boolean {
  return TEXT_EXT.has(path.extname(name).toLowerCase()) || TEXT_NAMES.has(name);
}

interface Chunk {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  tf: Map<string, number>;
  len: number;
}

/** The project's text files (relative, forward slashes), skipping ignored, dependency and build paths. */
async function listFiles(root: string, maxFiles: number): Promise<string[]> {
  const ignored = await aiIgnored(root);
  const files: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    if (files.length >= maxFiles) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (files.length >= maxFiles) return;
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (ignored(r, e.isDirectory())) continue;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r);
      else if (e.isFile() && indexable(e.name)) files.push(r);
    }
  };
  await walk(root, "");
  return files;
}

function chunksOf(rel: string, text: string, window: number): Chunk[] {
  const lines = text.split("\n");
  const step = Math.max(1, Math.floor((window * 3) / 4));
  const out: Chunk[] = [];
  for (let start = 0; start < lines.length; start += step) {
    const end = Math.min(lines.length, start + window);
    const body = lines.slice(start, end).join("\n");
    const tf = new Map<string, number>();
    const toks = tokenize(body);
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    out.push({ path: rel, startLine: start + 1, endLine: end, text: body, tf, len: toks.length });
    if (end >= lines.length) break;
  }
  return out;
}

/**
 * The passages of the project most relevant to `query`, best first. An empty or stop-word-only
 * query returns nothing.
 */
export async function searchCodebase(root: string, query: string, opts: CodebaseSearchOptions = {}): Promise<CodebaseHit[]> {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const max = Math.min(Math.max(Math.floor(opts.max ?? 8), 1), 50);
  const window = Math.min(Math.max(Math.floor(opts.window ?? 40), 5), 400);
  const files = await listFiles(root, opts.maxFiles ?? 4000);

  const chunks: Chunk[] = [];
  for (const rel of files) {
    const abs = path.join(root, rel);
    const info = await stat(abs).catch(() => undefined);
    if (!info || info.size > MAX_BYTES) continue;
    const buf = await readFile(abs).catch(() => undefined);
    if (!buf || buf.includes(0)) continue;
    chunks.push(...chunksOf(rel, buf.toString("utf8"), window));
  }
  if (!chunks.length) return [];

  // BM25 (k1 = 1.2, b = 0.75) over the chunks.
  const n = chunks.length;
  const avg = chunks.reduce((s, c) => s + c.len, 0) / n || 1;
  const df = new Map<string, number>();
  for (const t of terms) df.set(t, chunks.reduce((s, c) => s + (c.tf.has(t) ? 1 : 0), 0));
  const idf = (t: string) => {
    const d = df.get(t) ?? 0;
    return Math.log(1 + (n - d + 0.5) / (d + 0.5));
  };

  const scored: Array<Chunk & { score: number }> = [];
  for (const c of chunks) {
    let score = 0;
    let matched = 0;
    for (const t of terms) {
      const f = c.tf.get(t) ?? 0;
      if (!f) continue;
      matched++;
      score += idf(t) * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (c.len / avg))));
    }
    if (!score) continue;
    // Passages that match more of the question's words rank above ones that repeat one word.
    score *= 1 + matched / terms.length;
    // A query word in the file's path is a strong hint (e.g. "billing" → web/billing.js).
    const pathToks = new Set(tokenize(c.path));
    const inPath = terms.filter((t) => pathToks.has(t)).length;
    if (inPath) score *= 1 + 0.5 * inPath;
    scored.push({ ...c, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine);

  // Overlapping windows of the same file would repeat each other: keep the best, then non-overlapping ones.
  const picked: Array<Chunk & { score: number }> = [];
  for (const c of scored) {
    if (picked.length >= max) break;
    if (picked.some((p) => p.path === c.path && c.startLine <= p.endLine && p.startLine <= c.endLine)) continue;
    picked.push(c);
  }
  return picked.map((c) => ({ path: c.path, startLine: c.startLine, endLine: c.endLine, score: Math.round(c.score * 1000) / 1000, text: c.text }));
}
