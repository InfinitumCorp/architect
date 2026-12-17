import { lstat, realpath, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isGuestOwner } from "./guest-access.js";

const queues = new Map<string, Promise<unknown>>();

/** Runs `fn` after every earlier call with the same key has settled (within this process). */
export function withFileLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(key, next);
  const release = () => {
    if (queues.get(key) === next) queues.delete(key);
  };
  next.then(release, release);
  return next;
}

/**
 * Keep the newest `max` records of each owner, in their original order. A shared cap would let one
 * person's writes delete everyone else's records.
 *
 * Signed-out guests are the exception: they pick their own id, so all of them together count as one
 * owner. Changing ids neither grows a store without end nor pushes anyone else's records out.
 */
export function capPerOwner<T extends { owner: string }>(list: T[], max: number): T[] {
  const count = new Map<string, number>();
  const keep: T[] = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i]!;
    const bucket = isGuestOwner(item.owner) ? "guest:" : item.owner;
    const n = (count.get(bucket) ?? 0) + 1;
    count.set(bucket, n);
    if (n <= max) keep.push(item);
  }
  return keep.reverse();
}

/**
 * Replace a file in one step: write beside it, then rename over it. A crash or a full disk
 * leaves the previous contents intact instead of a half-written file.
 */
export async function atomicWrite(file: string, data: Uint8Array | string): Promise<void> {
  const tmp = path.join(path.dirname(file), `${path.basename(file)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  try {
    await writeFile(tmp, data);
    // Windows refuses to replace a file another handle is reading (EPERM/EBUSY/EACCES): retry briefly.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (attempt >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(code)) throw err;
        await new Promise((r) => setTimeout(r, 10 + attempt * 10));
      }
    }
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Whether `full`, a path under `root`, still lands inside `root` once symlinks are followed. A file
 * that does not exist yet is judged by its nearest existing folder. A symlink whose target is missing
 * is refused: writing through it would create the target wherever it points.
 */
export async function staysInside(root: string, full: string): Promise<boolean> {
  const rootReal = await realpath(root).catch(() => root);
  let cursor = full;
  for (;;) {
    try {
      const rel = path.relative(rootReal, await realpath(cursor));
      return !(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      if ((await lstat(cursor).catch(() => undefined))?.isSymbolicLink()) return false;
      const parent = path.dirname(cursor);
      if (parent === cursor) return true;
      cursor = parent;
    }
  }
}
