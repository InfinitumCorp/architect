/**
 * A codebase symbol index, like Cursor's @-symbol and "Go to symbol in workspace": functions,
 * classes, interfaces, types and top-level constants across common languages, found by
 * line patterns (no language server needed) and ranked by a fuzzy match on the name.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { CodebaseService } from "./code.js";
import { aiIgnored } from "./ignore.js";

export interface CodeSymbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "const" | "method" | "struct" | "enum";
  path: string;
  line: number;
}

const SKIP = new Set([".git", "node_modules", ".conductor", ".architect", "dist", "build", ".next", ".turbo", ".cache", "coverage", "__pycache__", ".venv", "venv", "target", ".idea", ".gradle"]);

type Rule = [RegExp, CodeSymbol["kind"]];
const JS: Rule[] = [
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/, "function"],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, "class"],
  [/^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, "interface"],
  [/^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=/, "type"],
  [/^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, "enum"],
  [/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, "function"],
  [/^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)/, "const"],
];
const RULES: Record<string, Rule[]> = {
  ".ts": JS, ".tsx": JS, ".js": JS, ".jsx": JS, ".mjs": JS, ".cjs": JS, ".mts": JS, ".cts": JS,
  ".py": [[/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, "function"], [/^\s*class\s+([A-Za-z_]\w*)/, "class"]],
  ".go": [[/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, "function"], [/^type\s+([A-Za-z_]\w*)\s+struct\b/, "struct"], [/^type\s+([A-Za-z_]\w*)\s+interface\b/, "interface"]],
  ".rs": [[/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, "function"], [/^\s*(?:pub\s+)?struct\s+([A-Za-z_]\w*)/, "struct"], [/^\s*(?:pub\s+)?enum\s+([A-Za-z_]\w*)/, "enum"], [/^\s*(?:pub\s+)?trait\s+([A-Za-z_]\w*)/, "interface"]],
  ".java": [[/^\s*(?:public|private|protected|static|final|abstract|\s)*\s*(?:class|record)\s+([A-Za-z_]\w*)/, "class"], [/^\s*(?:public|private|protected|static|final|abstract|\s)*interface\s+([A-Za-z_]\w*)/, "interface"], [/^\s*(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?[\w<>[\],\s]+\s+([a-z]\w*)\s*\(/, "method"]],
  ".kt": [[/^\s*(?:[a-z]+\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)/, "function"], [/^\s*(?:[a-z]+\s+)*(?:class|object)\s+([A-Za-z_]\w*)/, "class"], [/^\s*(?:[a-z]+\s+)*interface\s+([A-Za-z_]\w*)/, "interface"]],
  ".cs": [[/^\s*(?:[a-z]+\s+)*(?:class|record|struct)\s+([A-Za-z_]\w*)/, "class"], [/^\s*(?:[a-z]+\s+)*interface\s+([A-Za-z_]\w*)/, "interface"]],
  ".rb": [[/^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/, "function"], [/^\s*(?:class|module)\s+([A-Z]\w*)/, "class"]],
  ".php": [[/^\s*(?:[a-z]+\s+)*function\s+([A-Za-z_]\w*)/, "function"], [/^\s*(?:[a-z]+\s+)*class\s+([A-Za-z_]\w*)/, "class"]],
  ".swift": [[/^\s*(?:[a-z]+\s+)*func\s+([A-Za-z_]\w*)/, "function"], [/^\s*(?:[a-z]+\s+)*(?:class|struct|enum|protocol|actor)\s+([A-Za-z_]\w*)/, "class"]],
};

/** Every symbol defined in one file's text. */
export function symbolsIn(relPath: string, text: string): CodeSymbol[] {
  const rules = RULES[path.extname(relPath).toLowerCase()];
  if (!rules) return [];
  const out: CodeSymbol[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length > 400) continue;
    for (const [re, kind] of rules) {
      const m = re.exec(line);
      if (m?.[1]) {
        out.push({ name: m[1], kind, path: relPath, line: i + 1 });
        break;
      }
    }
  }
  return out;
}

/** Fuzzy score: exact > prefix > substring > in-order subsequence; 0 means no match. */
export function fuzzyScore(name: string, query: string): number {
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  if (n === q) return 1000;
  if (n.startsWith(q)) return 800 - n.length;
  const at = n.indexOf(q);
  if (at >= 0) return 600 - at - n.length;
  let j = 0;
  let gaps = 0;
  for (let i = 0; i < n.length && j < q.length; i++) {
    if (n[i] === q[j]) j++;
    else if (j > 0) gaps++;
  }
  return j === q.length ? Math.max(1, 300 - gaps - n.length) : 0;
}

/** Search the project's symbols. An empty query lists them in file order. */
export async function searchSymbols(code: CodebaseService, query = "", max = 100): Promise<CodeSymbol[]> {
  const limit = Math.min(Math.max(max, 1), 1000);
  const found: Array<CodeSymbol & { score: number }> = [];
  let files = 0;
  const ignored = await aiIgnored(code.root);
  const walk = async (dir: string): Promise<void> => {
    if (files > 5000) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (ignored(code.rel(full), e.isDirectory())) continue;
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && RULES[path.extname(e.name).toLowerCase()]) {
        files++;
        const info = await stat(full).catch(() => null);
        if (!info || info.size > 1_000_000) continue;
        const text = await readFile(full, "utf8").catch(() => "");
        for (const s of symbolsIn(code.rel(full), text)) {
          const score = fuzzyScore(s.name, query);
          if (score > 0) found.push({ ...s, score });
        }
      }
    }
  };
  await walk(code.root);
  if (query) found.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  return found.slice(0, limit).map(({ score: _s, ...s }) => s);
}

/** Outline of one file (Cursor's Outline view): its symbols in source order. Refuses AI-ignored files. */
export async function fileOutline(code: CodebaseService, relPath: string): Promise<{ path: string; symbols: CodeSymbol[] }> {
  const file = await code.read(relPath);
  if ((await aiIgnored(code.root))(file.path)) throw new Error(`${file.path} is excluded from AI by the project's ignore file`);
  return { path: file.path, symbols: symbolsIn(file.path, file.content) };
}

/** Go to definition: where a symbol is defined, by exact name (Cursor's F12). Declarations only, AI-ignored files left out. */
export async function findDefinitions(code: CodebaseService, name: string, max = 20): Promise<{ name: string; definitions: CodeSymbol[] }> {
  if (!/^[A-Za-z_$][\w$]*[?!]?$/.test(name)) throw new Error("name must be a plain identifier");
  const all = await searchSymbols(code, name, 1000);
  return { name, definitions: all.filter((s) => s.name === name).slice(0, Math.min(Math.max(max, 1), 100)) };
}
