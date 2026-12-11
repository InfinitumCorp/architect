import { lstat, realpath, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

/**
 * Resolve a caller-supplied path under `root`, refusing anything outside it, also through a symlink.
 * The nearest existing ancestor is checked with realpath. A link that points nowhere is refused too:
 * realpath cannot see where it leads, and writing through it would create its (possibly outside) target.
 */
export async function confinedPath(root: string, p: string, what: string, rootReal?: string): Promise<string> {
  const outside = () => new Error(`path "${p}" is outside the ${what}`);
  const full = path.resolve(root, p || ".");
  const rel = path.relative(root, full);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw outside();
  const base = rootReal ?? (await realpath(root));
  let cursor = full;
  for (;;) {
    try {
      const real = await realpath(cursor);
      const relReal = path.relative(base, real);
      if (relReal === ".." || relReal.startsWith(`..${path.sep}`) || path.isAbsolute(relReal)) throw outside();
      return full;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      const link = await lstat(cursor).then((s) => s.isSymbolicLink(), () => false);
      if (link) throw new Error(`path "${p}" goes through a broken link`);
      const parent = path.dirname(cursor);
      if (parent === cursor) return full;
      cursor = parent;
    }
  }
}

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
 */
export function capPerOwner<T extends { owner: string }>(list: T[], max: number): T[] {
  const count = new Map<string, number>();
  const keep: T[] = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i]!;
    const n = (count.get(item.owner) ?? 0) + 1;
    count.set(item.owner, n);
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
