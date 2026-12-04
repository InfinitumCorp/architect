/**
 * Ignore status: whether paths are kept away from models by .architectignore / .cursorignore,
 * so the IDE can show why a file is missing from search, mentions or review (read-only).
 */
import { stat } from "node:fs/promises";
import type { CodebaseService } from "./code.js";
import { aiIgnored, IGNORE_FILES } from "./ignore.js";

export interface IgnoreStatus {
  path: string;
  ignored: boolean;
}

/** Report which of up to 100 project paths are AI-ignored. Paths outside the project are refused. */
export async function ignoreStatus(code: CodebaseService, paths: string[]): Promise<{ files: string[]; statuses: IgnoreStatus[] }> {
  if (!paths.length) throw new Error("at least one path is required");
  if (paths.length > 100) throw new Error("at most 100 paths per request");
  const ignored = await aiIgnored(code.root);
  const statuses: IgnoreStatus[] = [];
  for (const p of paths) {
    const full = await code.resolve(p);
    const rel = code.rel(full);
    const isDir = (await stat(full).catch(() => null))?.isDirectory() ?? false;
    statuses.push({ path: rel, ignored: ignored(rel, isDir) });
  }
  const files: string[] = [];
  for (const name of IGNORE_FILES) {
    if ((await stat(await code.resolve(name)).catch(() => null))?.isFile()) files.push(name);
  }
  return { files, statuses };
}
