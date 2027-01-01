/**
 * Project memory: CONDUCTOR.md files, read hierarchically like CLAUDE.md. The project root's file applies
 * everywhere; a file in a subfolder applies to work on that folder. For a set of target paths, the files
 * are returned root first, nearest last, so the most specific instruction comes last in the prompt.
 *
 * Safety: symlinked memory files are skipped, paths containing ".." are refused, AI-ignored files are
 * skipped, and reads and writes stay inside the project folder.
 */
import { lstat, readFile, rename, writeFile, rm } from "node:fs/promises";
import path from "node:path";

export const MEMORY_FILE = "CONDUCTOR.md";
/** The name used before the 2027-01-01 rebrand; still read when a folder has no CONDUCTOR.md. */
export const LEGACY_MEMORY_FILE = "ARCHITECT.md";
export const MEMORY_MAX_WRITE_BYTES = 64_000;
export const MEMORY_PER_FILE_CHARS = 6_000;
export const MEMORY_TOTAL_CHARS = 20_000;

export interface MemorySection {
  path: string;
  text: string;
  truncated: boolean;
}

/** Folders from the project root down to the folder that holds each path (root is ""). */
export function memoryDirs(relPaths: readonly string[]): string[] {
  const seen = new Set<string>([""]);
  for (const raw of relPaths) {
    const segments = raw.replace(/\\/g, "/").split("/").filter((s) => s && s !== ".");
    if (segments.includes("..")) throw new Error(`path must stay inside the project: ${raw}`);
    // The last segment is the file itself; its ancestors are the folders that can carry memory.
    let acc = "";
    for (const folder of segments.slice(0, -1)) {
      acc = acc ? `${acc}/${folder}` : folder;
      seen.add(acc);
    }
  }
  return [...seen].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
}

/** The memory file's project-relative path for a folder ("" is the root). */
export function memoryFileFor(dir: string): string {
  return dir ? `${dir}/${MEMORY_FILE}` : MEMORY_FILE;
}

/**
 * Reads the CONDUCTOR.md files that apply to `relPaths`, root first. Missing, empty, symlinked and
 * AI-ignored files are skipped. The total is capped so memory cannot crowd out the task.
 */
export async function readProjectMemory(
  root: string,
  relPaths: readonly string[],
  opts: { isIgnored?: (rel: string) => boolean; perFile?: number; total?: number } = {},
): Promise<MemorySection[]> {
  const perFile = opts.perFile ?? MEMORY_PER_FILE_CHARS;
  const total = opts.total ?? MEMORY_TOTAL_CHARS;
  const out: MemorySection[] = [];
  let used = 0;
  for (const dir of memoryDirs(relPaths)) {
    let rel = memoryFileFor(dir);
    if (opts.isIgnored?.(rel)) continue;
    let full = path.join(root, rel);
    let st = await lstat(full).catch(() => null);
    if (!st) {
      const legacyRel = dir ? `${dir}/${LEGACY_MEMORY_FILE}` : LEGACY_MEMORY_FILE;
      if (opts.isIgnored?.(legacyRel)) continue;
      const legacyFull = path.join(root, legacyRel);
      const legacySt = await lstat(legacyFull).catch(() => null);
      if (legacySt) { rel = legacyRel; full = legacyFull; st = legacySt; }
    }
    if (!st || !st.isFile()) continue; // missing, a folder, or a symlink (lstat reports links as non-files)
    const text = (await readFile(full, "utf8").catch(() => "")).replace(/^﻿/, "").trim();
    if (!text) continue;
    const room = total - used;
    if (room <= 0) break;
    const cap = Math.min(perFile, room);
    const truncated = text.length > cap;
    const body = truncated ? text.slice(0, cap) : text;
    used += body.length;
    out.push({ path: rel, text: body, truncated });
  }
  return out;
}

/** The memory block for a prompt, or "" when there is none. */
export function memoryPrompt(sections: readonly MemorySection[]): string {
  return sections
    .map((s) => `--- ${s.path} (project memory${s.truncated ? ", truncated" : ""}) ---\n${s.text}`)
    .join("\n\n");
}

/**
 * Writes the root CONDUCTOR.md atomically (temp file, then rename). Refuses content over the cap and a
 * root file that is a symlink. Returns the bytes written.
 */
export async function writeProjectMemory(root: string, content: string): Promise<{ path: string; bytes: number }> {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MEMORY_MAX_WRITE_BYTES) throw new RangeError(`CONDUCTOR.md is limited to ${MEMORY_MAX_WRITE_BYTES} bytes`);
  const full = path.join(root, MEMORY_FILE);
  const existing = await lstat(full).catch(() => null);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error(`${MEMORY_FILE} must be a regular file`);
  }
  const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, content, "utf8");
    await rename(tmp, full);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return { path: MEMORY_FILE, bytes };
}
