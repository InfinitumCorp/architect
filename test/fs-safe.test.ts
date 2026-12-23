import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atomicWrite, staysInside, withFileLock } from "../src/fs-safe.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "fs-safe-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("withFileLock", () => {
  it("runs same-key calls in order, even when an earlier one is slower", async () => {
    const order: number[] = [];
    const a = withFileLock("k", async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push(1);
    });
    const b = withFileLock("k", async () => {
      order.push(2);
    });
    await Promise.all([a, b]);
    expect(order).toEqual([1, 2]);
  });

  it("keeps going after an earlier call rejects, and still reports that rejection", async () => {
    const a = withFileLock("k2", async () => {
      throw new Error("boom");
    });
    const b = withFileLock("k2", async () => "ok");
    await expect(a).rejects.toThrow("boom");
    await expect(b).resolves.toBe("ok");
  });

  it("does not serialise different keys", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = withFileLock("slow", () => gate);
    await expect(withFileLock("fast", async () => 7)).resolves.toBe(7);
    release();
    await slow;
  });
});

describe("atomicWrite", () => {
  it("creates and replaces a file, leaving no temp files behind", async () => {
    const file = path.join(dir, "a.json");
    await atomicWrite(file, "one");
    await atomicWrite(file, new TextEncoder().encode("two"));
    expect(await readFile(file, "utf8")).toBe("two");
    expect(await readdir(dir)).toEqual(["a.json"]);
  });

  it("rejects, keeps the old contents and cleans up when the target cannot be replaced", async () => {
    const target = path.join(dir, "target");
    await mkdir(target);
    await expect(atomicWrite(target, "x")).rejects.toBeTruthy();
    expect(await readdir(dir)).toEqual(["target"]);
  });
});

describe("staysInside", () => {
  it("accepts existing and not-yet-existing paths under the root", async () => {
    await writeFile(path.join(dir, "f.txt"), "x");
    expect(await staysInside(dir, path.join(dir, "f.txt"))).toBe(true);
    expect(await staysInside(dir, path.join(dir, "new", "deep", "g.txt"))).toBe(true);
  });

  it("refuses a path that resolves outside the root", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "fs-safe-out-"));
    try {
      expect(await staysInside(dir, path.join(outside, "x.txt"))).toBe(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses symlinks that escape, including dangling ones", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "fs-safe-out-"));
    try {
      try {
        await symlink(outside, path.join(dir, "link"), "junction");
        await symlink(path.join(outside, "missing"), path.join(dir, "dangling"), "junction");
      } catch {
        return; // symlinks unavailable on this machine
      }
      expect(await staysInside(dir, path.join(dir, "link", "x.txt"))).toBe(false);
      expect(await staysInside(dir, path.join(dir, "dangling"))).toBe(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
