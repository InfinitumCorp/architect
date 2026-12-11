/**
 * Project import diagram (Cursor-style code map, drawn as Mermaid). Deterministic: no model call.
 *   importEdges  — the relative imports one JS/TS source file makes (import, export-from, require, dynamic import).
 *   diagramFor   — a Mermaid flowchart of which project files import which, read-only, AI-ignored files left out.
 */
import path from "node:path";
import type { CodebaseService } from "./code.js";
import { aiIgnored } from "./ignore.js";

const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"];

/** The module specifiers a JS/TS file imports relatively (starting with "./" or "../"). */
export function importEdges(text: string): string[] {
  const out = new Set<string>();
  const patterns = [
    /\bimport\s+(?:[^'";]*?\s+from\s+)?["']([^"']+)["']/g, // import x from "y"; import "y"
    /\bexport\s+[^'";]*?\s+from\s+["']([^"']+)["']/g, // export { a } from "y"
    /\brequire\(\s*["']([^"']+)["']\s*\)/g, // require("y")
    /\bimport\(\s*["']([^"']+)["']\s*\)/g, // import("y")
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const spec = m[1]!;
      if (spec.startsWith("./") || spec.startsWith("../")) out.add(spec);
    }
  }
  return [...out];
}

/** Resolve a relative specifier against the importing file, among the project's known source files. */
export function resolveImport(fromRel: string, spec: string, known: Set<string>): string | undefined {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  // TypeScript-style "./x.js" specifiers point at "./x.ts": try the literal path and the extensionless stem.
  const stems = new Set([base, base.replace(/\.(m|c)?jsx?$|\.(m|c)?tsx?$/, "")]);
  for (const stem of stems) {
    for (const suffix of RESOLVE_SUFFIXES) {
      const cand = stem + suffix;
      if (known.has(cand) && SOURCE_EXT.has(path.posix.extname(cand))) return cand;
    }
  }
  return undefined;
}

export interface DiagramNode { path: string; imports: number; importedBy: number }
export interface ImportDiagram { mermaid: string; nodes: DiagramNode[]; edges: Array<{ from: string; to: string }>; truncated: boolean }

const mermaidLabel = (p: string): string => p.replace(/"/g, "#quot;");

/** A Mermaid flowchart of the project's relative JS/TS imports (AI-ignored files left out). */
export async function diagramFor(code: CodebaseService, maxFiles = 150): Promise<ImportDiagram> {
  const ignored = await aiIgnored(code.root);
  const files: string[] = [];
  const walk = async (nodes: Awaited<ReturnType<CodebaseService["tree"]>>): Promise<void> => {
    for (const n of nodes) {
      if (n.type === "dir") { if (!ignored(n.path, true)) await walk(n.children ?? []); continue; }
      if (!SOURCE_EXT.has(path.posix.extname(n.path).toLowerCase()) || ignored(n.path)) continue;
      files.push(n.path);
    }
  };
  await walk(await code.tree("", 12));
  const known = new Set(files);
  const cap = Math.min(Math.max(maxFiles, 1), 500);
  const scanned = files.slice(0, cap);
  const truncated = files.length > cap;

  const edges: Array<{ from: string; to: string }> = [];
  const imports = new Map<string, number>();
  const importedBy = new Map<string, number>();
  for (const rel of scanned) {
    let text: string;
    try { text = (await code.read(rel)).content; } catch { continue; }
    const seen = new Set<string>();
    for (const spec of importEdges(text)) {
      const to = resolveImport(rel, spec, known);
      if (!to || to === rel || seen.has(to) || ignored(to)) continue;
      seen.add(to);
      edges.push({ from: rel, to });
      imports.set(rel, (imports.get(rel) ?? 0) + 1);
      importedBy.set(to, (importedBy.get(to) ?? 0) + 1);
    }
  }

  const ids = new Map<string, string>();
  const nodeIds = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();
  nodeIds.forEach((p, i) => ids.set(p, `n${i}`));
  const lines = ["flowchart LR"];
  for (const p of nodeIds) lines.push(`  ${ids.get(p)}["${mermaidLabel(p)}"]`);
  for (const e of edges) lines.push(`  ${ids.get(e.from)} --> ${ids.get(e.to)}`);
  const nodes: DiagramNode[] = nodeIds.map((p) => ({ path: p, imports: imports.get(p) ?? 0, importedBy: importedBy.get(p) ?? 0 }));
  return { mermaid: lines.join("\n"), nodes, edges, truncated };
}
