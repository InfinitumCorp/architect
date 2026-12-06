import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RunStore, safeRel } from "../src/store.js";
import type { Run, RunEvent } from "../src/types.js";

const mk = (id: string, createdAt: string, extra: Record<string, unknown> = {}) =>
  ({ id, createdAt, ...extra }) as unknown as Run;

async function withStore(fn: (s: RunStore, root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "arch-store-"));
  try {
    await fn(new RunStore(root), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("safeRel", () => {
  it("normalizes separators and rejects escapes", () => {
    expect(safeRel("evidence\\a.png")).toBe("evidence/a.png");
    for (const bad of ["", "/etc/passwd", "C:/x", "../x", "a/../../x"]) {
      expect(() => safeRel(bad)).toThrow(/invalid run file path/);
    }
  });
});

describe("RunStore", () => {
  it("rejects invalid run ids", async () => {
    await withStore(async (s) => {
      expect(() => s.runDir("../evil")).toThrow(/invalid run id/);
      expect(() => s.runDir("notrun_1")).toThrow(/invalid run id/);
    });
  });

  it("saves, loads and checks existence", async () => {
    await withStore(async (s) => {
      expect(await s.exists("run_a1")).toBe(false);
      await s.save(mk("run_a1", "2026-01-01T00:00:00Z", { goal: "x" }));
      expect(await s.exists("run_a1")).toBe(true);
      expect((await s.load("run_a1") as unknown as { goal: string }).goal).toBe("x");
    });
  });

  it("applies concurrent saves in order and leaves no tmp files", async () => {
    await withStore(async (s) => {
      const ps = [];
      for (let i = 0; i < 15; i++) ps.push(s.save(mk("run_b1", "2026-01-01T00:00:00Z", { n: i })));
      await Promise.all(ps);
      expect((await s.load("run_b1") as unknown as { n: number }).n).toBe(14);
      expect(await readdir(s.runDir("run_b1"))).toEqual(["run.json"]);
    });
  });

  it("appends and reads events; empty when none", async () => {
    await withStore(async (s) => {
      expect(await s.events("run_c1")).toEqual([]);
      await s.appendEvent({ runId: "run_c1", n: 1 } as unknown as RunEvent);
      await s.appendEvent({ runId: "run_c1", n: 2 } as unknown as RunEvent);
      const evs = (await s.events("run_c1")) as unknown as { n: number }[];
      expect(evs.map((e) => e.n)).toEqual([1, 2]);
    });
  });

  it("lists newest first, honors limit, skips corrupt runs", async () => {
    await withStore(async (s) => {
      expect(await s.list()).toEqual([]);
      await s.save(mk("run_d1", "2026-01-01T00:00:00Z"));
      await s.save(mk("run_d2", "2026-03-01T00:00:00Z"));
      await s.save(mk("run_d3", "2026-02-01T00:00:00Z"));
      await s.putFile("run_d4", "notes.txt", "no run.json here");
      expect((await s.list()).map((r) => r.id)).toEqual(["run_d2", "run_d3", "run_d1"]);
      expect((await s.list(2)).map((r) => r.id)).toEqual(["run_d2", "run_d3"]);
    });
  });

  it("puts and gets files, blocking traversal", async () => {
    await withStore(async (s) => {
      await s.putFile("run_e1", "evidence/a.txt", "hi");
      expect(new TextDecoder().decode(await s.getFile("run_e1", "evidence/a.txt"))).toBe("hi");
      await expect(s.putFile("run_e1", "../x", "no")).rejects.toThrow(/invalid run file path/);
      await expect(s.getFile("run_e1", "../../x")).rejects.toThrow(/invalid run file path/);
    });
  });
});
