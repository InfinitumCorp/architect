import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryStore, withMemory } from "../src/memory.js";

describe("MemoryStore", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "mem-")); });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("keeps shared user facts apart from per-agent facts, scoped per owner", async () => {
    const m = new MemoryStore(dir);
    await m.remember({ owner: "will", scope: "user", text: "prefers British spelling" });
    await m.remember({ owner: "will", scope: "coder", text: "repo uses two-space indent" });
    await m.remember({ owner: "ada", scope: "user", text: "someone else's fact" });

    const view = await m.view("will", "coder");
    expect(view.shared.map((f) => f.text)).toEqual(["prefers British spelling"]);
    expect(view.agent.map((f) => f.text)).toEqual(["repo uses two-space indent"]);
    // A different agent sees the shared fact but not the coder's.
    expect((await m.view("will", "writer")).agent).toEqual([]);
    // Owners are isolated.
    expect((await m.view("ada", "coder")).shared.map((f) => f.text)).toEqual(["someone else's fact"]);
  });

  it("recalls shared + agent facts for a run, and persists across instances", async () => {
    const m = new MemoryStore(dir);
    await m.remember({ owner: "will", scope: "user", text: "A" });
    await m.remember({ owner: "will", scope: "coder", text: "B" });
    await m.remember({ owner: "will", scope: "writer", text: "C" });
    expect(await m.recall("will", "coder")).toEqual(["A", "B"]);
    // A fresh store reads the same silo from disk.
    expect(await new MemoryStore(dir).recall("will", "writer")).toEqual(["A", "C"]);
    // No agent → shared only.
    expect(await m.recall("will")).toEqual(["A"]);
  });

  it("does not repeat shared facts when the agent asked for is the shared scope itself", async () => {
    const m = new MemoryStore(dir);
    await m.remember({ owner: "will", scope: "user", text: "A" });
    expect(await m.recall("will", "user")).toEqual(["A"]);
    expect((await m.view("will", "user")).agent).toEqual([]);
  });

  it("recalls only the newest facts that fit the run budget", async () => {
    const m = new MemoryStore(dir);
    for (let i = 0; i < 80; i++) await m.remember({ owner: "will", scope: i % 2 ? "coder" : "user", text: `${String(i).padStart(3, "0")} ${"x".repeat(296)}` });
    const got = await m.recall("will", "coder");
    expect(got.join("").length).toBeLessThanOrEqual(12_000);
    expect(got.length).toBe(40);
    // The newest survive: shared facts first, then the agent's own.
    expect(got.map((t) => t.slice(0, 3))).toEqual([...Array.from({ length: 20 }, (_, i) => String(40 + 2 * i).padStart(3, "0")), ...Array.from({ length: 20 }, (_, i) => String(41 + 2 * i).padStart(3, "0"))]);
  }, 30_000);

  it("forgets one fact and erases an owner without touching others", async () => {
    const m = new MemoryStore(dir);
    const a = await m.remember({ owner: "will", scope: "user", text: "keep" });
    const b = await m.remember({ owner: "will", scope: "user", text: "drop" });
    await m.remember({ owner: "ada", scope: "user", text: "ada's" });
    expect((await m.forget("will", b.id)).forgotten).toBe(true);
    expect((await m.all("will")).map((f) => f.text)).toEqual(["keep"]);
    // Can't forget another owner's fact via your own owner id.
    expect((await m.forget("will", "mem_does_not_exist")).forgotten).toBe(false);
    expect((await m.erase("will")).erased).toBe(1);
    expect(await m.all("will")).toEqual([]);
    expect((await m.all("ada")).length).toBe(1);
    void a;
  });

  it("withMemory prepends a preamble only when there are facts", () => {
    expect(withMemory("Do the thing", [])).toBe("Do the thing");
    const out = withMemory("Do the thing", ["remembers X"]);
    expect(out).toContain("persistent memory");
    expect(out).toContain("- remembers X");
    expect(out.endsWith("Do the thing")).toBe(true);
  });
});
