/**
 * Project slash commands, like Cursor's `.cursor/commands/*.md` (and Claude Code's custom commands):
 * a Markdown file in `.conductor/commands/` or `.cursor/commands/` becomes `/name` in any task for that
 * project. `/release 1.4.0` expands to the file's text; `$ARGUMENTS` in the file is replaced by what
 * follows the command, otherwise it is appended. They live with the repository, so a team shares them.
 *
 * A person's own saved skill of the same name wins (it is more specific to them), and built-in
 * commands (/plan, /ask…) are never shadowed. Listed at GET /v1/code/commands.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { RESERVED_SLUGS, slugify } from "./agent-skills.js";
import { staysInside } from "./fs-safe.js";

/** Searched in this order: Conductor's own folder first. */
export const COMMAND_DIRS = [".conductor/commands", ".architect/commands", ".cursor/commands"];
const MAX_BODY = 16_000;
const MAX_COMMANDS = 200;

export interface ProjectCommand {
  name: string;
  path: string;
  /** The first non-empty line, for the list. */
  description: string;
}

/** Every project command, by name (a name in an earlier folder hides the same name in a later one). */
export async function listCommands(root: string): Promise<ProjectCommand[]> {
  const seen = new Map<string, ProjectCommand>();
  for (const dir of COMMAND_DIRS) {
    // A linked folder must not turn notes from elsewhere on the machine into commands.
    if (!(await staysInside(root, path.join(root, dir)).catch(() => false))) continue;
    const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
      const name = slugify(e.name.replace(/\.md$/i, ""));
      if (!name || RESERVED_SLUGS.has(name) || seen.has(name)) continue;
      const rel = `${dir}/${e.name}`;
      const text = await readFile(path.join(root, dir, e.name), "utf8").catch(() => "");
      const first = text.replace(/^---[\s\S]*?\n---\s*\n/, "").split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
      seen.set(name, { name, path: rel, description: first.slice(0, 160) });
      if (seen.size >= MAX_COMMANDS) break;
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The body of the project command `/slug`, or undefined. Frontmatter is dropped. */
export async function readCommand(root: string, slug: string): Promise<string | undefined> {
  const name = slugify(slug);
  if (!name || RESERVED_SLUGS.has(name)) return undefined;
  const cmd = (await listCommands(root)).find((c) => c.name === name);
  if (!cmd) return undefined;
  const text = await readFile(path.join(root, cmd.path), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const body = text.replace(/^﻿/, "").replace(/^---[\s\S]*?\n---\s*\n/, "").trim();
  return body ? body.slice(0, MAX_BODY) : undefined;
}

/** Expand a leading `/slug args` with the command's body ($ARGUMENTS replaced, or the args appended). */
export function expandCommand(goal: string, slug: string, body: string): string {
  const m = /^\s*\/([a-z0-9][a-z0-9-]*)\b[ \t]*/i.exec(goal);
  if (!m || slugify(m[1]!) !== slugify(slug)) return goal;
  const rest = goal.slice(m[0].length).trim();
  if (body.includes("$ARGUMENTS")) return body.split("$ARGUMENTS").join(rest);
  return rest ? `${body}\n\n${rest}` : body;
}
