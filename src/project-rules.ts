/**
 * Project rules, like Cursor's `.cursor/rules/*.mdc`: each rule file may start with frontmatter
 *
 *   ---
 *   description: How we write API handlers
 *   globs: src/api/**, *.handler.ts
 *   alwaysApply: false
 *   ---
 *
 * and is applied the way Cursor applies it:
 *   always      alwaysApply: true                → the whole rule goes into every prompt
 *   auto        globs set                        → the whole rule goes in when a file in play matches
 *   requested   a description, no globs          → listed by description; the agent reads it if relevant
 *   manual      neither                          → listed by name only; used when someone @-mentions it
 * `.architect/rules/` is read the same way (ARCHITECT's own name for the folder).
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isIgnored, parseIgnore } from "./ignore.js";

export const RULE_DIRS = [".cursor/rules", ".architect/rules"];

export interface ProjectRule {
  path: string;
  description: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
}

const unquote = (v: string) => v.trim().replace(/^["']|["']$/g, "");

/** Parse one rule file. A file without frontmatter is an always-applied rule (Cursor's legacy behaviour). */
export function parseRule(rel: string, text: string): ProjectRule {
  const src = text.replace(/^﻿/, "");
  // An empty block ("---" then "---") is frontmatter too; a block with no "key:" line is a rule that
  // merely opens with a horizontal rule, and stretching to a later "---" would drop its text.
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m || (m[1]?.trim() && !/^[A-Za-z][\w-]*\s*:/m.test(m[1]))) return { path: rel, description: "", globs: [], alwaysApply: true, body: src.trim() };
  const meta: Record<string, string> = {};
  const lines = (m[1] ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    let value = kv[2]!;
    // A YAML list on the following lines ("- src/**").
    if (!value.trim()) {
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1]!)) items.push(unquote(lines[++i]!.replace(/^\s*-\s+/, "")));
      value = items.join(",");
    }
    meta[kv[1]!.toLowerCase()] = value;
  }
  const globs = (meta.globs ?? "")
    .replace(/^\[|\]$/g, "")
    // Not on the commas inside braces: "**/*.{ts,tsx}" is one glob.
    .split(/,(?![^{}]*\})/)
    .map(unquote)
    .filter(Boolean);
  return {
    path: rel,
    description: unquote(meta.description ?? ""),
    globs,
    alwaysApply: /^true$/i.test(unquote(meta.alwaysapply ?? "")),
    body: src.slice(m[0].length).trim(),
  };
}

/** True when a project-relative path matches one of the rule's globs. */
export function ruleMatches(rule: ProjectRule, rel: string): boolean {
  if (!rule.globs.length) return false;
  return isIgnored(parseIgnore(rule.globs.flatMap(expandBraces).join("\n")), rel.replace(/\\/g, "/"));
}

/** "*.{ts,tsx}" → ["*.ts", "*.tsx"]; ignore-style matching has no braces of its own. */
function expandBraces(glob: string): string[] {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(glob);
  if (!m) return [glob];
  const head = glob.slice(0, m.index);
  const tail = glob.slice(m.index + m[0].length);
  return m[1]!.split(",").flatMap((part) => expandBraces(head + part.trim() + tail));
}

/** Every rule file under the rule folders (.mdc and .md), sorted by path. */
export async function loadRules(root: string, max = 100): Promise<ProjectRule[]> {
  const out: ProjectRule[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (out.length >= max) return;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r);
      else if (e.isFile() && /\.(mdc|md)$/i.test(e.name)) {
        const text = await readFile(path.join(dir, e.name), "utf8").catch(() => "");
        if (text.trim()) out.push(parseRule(r, text));
      }
    }
  };
  for (const d of RULE_DIRS) await walk(path.join(root, d), d);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The rules section for a prompt. Always rules and rules whose globs match `paths` are included in
 * full; the rest are listed so the agent can read one when it is relevant.
 */
export function rulesPrompt(rules: ProjectRule[], paths: readonly string[] = [], opts: { perRule?: number; listOthers?: boolean } = {}): string {
  const per = opts.perRule ?? 4_000;
  const full: string[] = [];
  const listed: string[] = [];
  for (const r of rules) {
    const hit = paths.filter((p) => ruleMatches(r, p));
    if (r.alwaysApply || hit.length) {
      const why = r.alwaysApply ? "always applies" : `applies to ${hit.slice(0, 3).join(", ")}`;
      const body = r.body.length > per ? `${r.body.slice(0, per)}\n… (rule truncated)` : r.body;
      if (body) full.push(`--- ${r.path} (${why}) ---\n${body}`);
    } else if (opts.listOthers !== false) {
      const scope = r.globs.length ? ` (for files matching ${r.globs.join(", ")})` : "";
      listed.push(`- ${r.path}${r.description ? `: ${r.description}` : ""}${scope}`);
    }
  }
  if (listed.length) full.push(`Other project rules (read one with workspace_read when it is relevant to the task):\n${listed.join("\n")}`);
  return full.join("\n\n");
}
