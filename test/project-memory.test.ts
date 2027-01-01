import { mkdtemp, mkdir, rm, symlink, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MEMORY_MAX_WRITE_BYTES,
  memoryDirs,
  memoryFileFor,
  memoryPrompt,
  readProjectMemory,
  writeProjectMemory,
} from "../src/project-memory.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "project-memory-"));
  await mkdir(path.join(dir, "src", "api"), { recursive: true });
  await writeFile(path.join(dir, "CONDUCTOR.md"), "Root: use pnpm.\n");
  await writeFile(path.join(dir, "src", "CONDUCTOR.md"), "Src: strict types.\n");
  await writeFile(path.join(dir, "src", "api", "CONDUCTOR.md"), "﻿Api: validate input.\n");
  await writeFile(path.join(dir, "src", "api", "handler.ts"), "export {};\n");
});
afterEach(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("memoryDirs", () => {
  it("lists root then each ancestor folder, nearest last", () => {
    expect(memoryDirs(["src/api/handler.ts"])).toEqual(["", "src", "src/api"]);
  });
  it("returns only the root for a root-level file and dedups shared folders", () => {
    expect(memoryDirs(["README.md"])).toEqual([""]);
    expect(memoryDirs(["src/a.ts", "src/b.ts"])).toEqual(["", "src"]);
  });
  it("normalises Windows separators and refuses traversal", () => {
    expect(memoryDirs(["src\\api\\x.ts"])).toEqual(["", "src", "src/api"]);
    expect(() => memoryDirs(["../outside/x.ts"])).toThrow(/inside the project/);
  });
  it("names the memory file per folder", () => {
    expect(memoryFileFor("")).toBe("CONDUCTOR.md");
    expect(memoryFileFor("src/api")).toBe("src/api/CONDUCTOR.md");
  });
});

describe("readProjectMemory", () => {
  it("returns applicable files root first, nearest last, BOM stripped", async () => {
    const got = await readProjectMemory(dir, ["src/api/handler.ts"]);
    expect(got.map((s) => s.path)).toEqual(["CONDUCTOR.md", "src/CONDUCTOR.md", "src/api/CONDUCTOR.md"]);
    expect(got[2]!.text).toBe("Api: validate input.");
  });
  it("skips AI-ignored memory files", async () => {
    const got = await readProjectMemory(dir, ["src/api/handler.ts"], { isIgnored: (rel) => rel.startsWith("src/") });
    expect(got.map((s) => s.path)).toEqual(["CONDUCTOR.md"]);
  });
  it("skips a symlinked memory file so it cannot leak content from outside the project", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "outside-"));
    try {
      await writeFile(path.join(outside, "secret.md"), "SECRET");
      await rm(path.join(dir, "src", "CONDUCTOR.md"));
      try {
        await symlink(path.join(outside, "secret.md"), path.join(dir, "src", "CONDUCTOR.md"));
      } catch {
        return; // symlinks need privileges on some Windows setups; the rule is still enforced where they exist
      }
      const got = await readProjectMemory(dir, ["src/api/handler.ts"]);
      expect(JSON.stringify(got)).not.toContain("SECRET");
    } finally {
      await rm(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  it("truncates per file and caps the total", async () => {
    const got = await readProjectMemory(dir, ["src/api/handler.ts"], { perFile: 5, total: 12 });
    expect(got[0]!.text).toBe("Root:");
    expect(got[0]!.truncated).toBe(true);
    expect(got.reduce((n, s) => n + s.text.length, 0)).toBeLessThanOrEqual(12);
  });
  it("returns nothing when the project has no memory", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "empty-"));
    try {
      expect(await readProjectMemory(empty, ["a/b.ts"])).toEqual([]);
    } finally {
      await rm(empty, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("memoryPrompt", () => {
  it("is empty without sections and labels truncated ones", () => {
    expect(memoryPrompt([])).toBe("");
    expect(memoryPrompt([{ path: "CONDUCTOR.md", text: "x", truncated: true }])).toBe("--- CONDUCTOR.md (project memory, truncated) ---\nx");
  });
});

describe("writeProjectMemory", () => {
  it("writes the root file atomically and reports bytes", async () => {
    const r = await writeProjectMemory(dir, "Use vitest.\n");
    expect(r).toEqual({ path: "CONDUCTOR.md", bytes: 12 });
    expect(await readFile(path.join(dir, "CONDUCTOR.md"), "utf8")).toBe("Use vitest.\n");
  });
  it("refuses content over the cap", async () => {
    await expect(writeProjectMemory(dir, "a".repeat(MEMORY_MAX_WRITE_BYTES + 1))).rejects.toBeInstanceOf(RangeError);
  });
});
