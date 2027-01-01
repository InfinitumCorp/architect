/**
 * AI ignore files, like Cursor's .cursorignore: paths listed in `.conductorignore` or `.cursorignore`
 * at the project root never reach a model. They are left out of search, symbols, @-mentions and the
 * composer's context, and inline edits refuse them. The editor can still open them.
 *
 * Syntax is the common subset of .gitignore: one pattern per line, `#` comments, `!` to re-include,
 * a trailing `/` for folders only, a leading `/` (or any inner `/`) to anchor at the root, `*`, `?`, `**`.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

// `.architectignore` is the pre-rebrand name and is still honoured.
export const IGNORE_FILES = [".conductorignore", ".architectignore", ".cursorignore"];

interface Rule {
  re: RegExp;
  negate: boolean;
  dirOnly: boolean;
}

function globToRegExp(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        out += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

export function parseIgnore(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    line = line.replace(/\/+$/, "");
    if (!line) continue;
    const anchored = line.startsWith("/") || line.slice(0, -1).includes("/");
    // Repeated ** segments match nothing more but would make the regular expression backtrack badly.
    line = line.replace(/^\/+/, "").replace(/\*{3,}/g, "**").replace(/(?:\*\*\/)+/g, "**/").replace(/(?:\/\*\*)+$/, "/**");
    if (line.length > 500) continue;
    const body = globToRegExp(line);
    // A match covers the path itself and everything under it.
    rules.push({ re: new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}(?:/.*)?$`, FOLD_CASE ? "i" : ""), negate, dirOnly });
  }
  return rules;
}

/** Windows and macOS open `.ENV` as `.env`, so there the rules ignore letter case. */
const FOLD_CASE = process.platform === "win32" || process.platform === "darwin";

/** The spelling the rules are tested against: `src/../a//b` is `a/b`, and Windows drops trailing dots and spaces from names. */
function normalizeRel(rel: string): string {
  let p = path.posix.normalize(rel.replace(/\\/g, "/")).replace(/^\/+/, "").replace(/\/+$/, "");
  if (process.platform === "win32") p = p.split("/").map((s) => (s === ".." ? s : s.replace(/[. ]+$/, "") || s)).join("/");
  return p === "." ? "" : p;
}

/** True when the forward-slash relative path is ignored. `isDir` tells folder-only rules apart. */
export function isIgnored(rules: Rule[], rel: string, isDir = false): boolean {
  const p = normalizeRel(rel);
  if (!p) return false;
  let ignored = false;
  for (const r of rules) {
    if (r.dirOnly && !isDir) {
      // A folder rule still covers files inside that folder.
      const parent = p.split("/").slice(0, -1).join("/");
      if (!parent || !r.re.test(parent)) continue;
    } else if (!r.re.test(p)) continue;
    ignored = !r.negate;
  }
  return ignored;
}

const cache = new Map<string, { at: number; rules: Rule[] }>();

/** The project's ignore rules, cached for 5 seconds. */
export async function ignoreRules(root: string): Promise<Rule[]> {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < 5_000) return hit.rules;
  const rules: Rule[] = [];
  for (const name of IGNORE_FILES) {
    const file = path.join(root, name);
    if (!(await stat(file).catch(() => null))?.isFile()) continue;
    rules.push(...parseIgnore(await readFile(file, "utf8").catch(() => "")));
  }
  cache.set(root, { at: Date.now(), rules });
  return rules;
}

/** A predicate over relative paths for this project: true means keep it away from models. */
export async function aiIgnored(root: string): Promise<(rel: string, isDir?: boolean) => boolean> {
  const rules = await ignoreRules(root);
  if (!rules.length) return () => false;
  return (rel, isDir) => isIgnored(rules, rel, isDir);
}
