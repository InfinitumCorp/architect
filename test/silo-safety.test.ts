import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { ActivityLog } from "../src/activity.js";
import { AtRest } from "../src/crypto/atrest.js";
import { MemoryStore } from "../src/memory.js";
import { ReceiptLedger } from "../src/receipts.js";
import { Scheduler, ScheduleStore, validateSchedule } from "../src/schedules.js";
import type { Run } from "../src/types.js";

const dir = () => mkdtemp(path.join(os.tmpdir(), "arch-silo-"));
const keyed = () => new AtRest({ masterKey: new Uint8Array(randomBytes(64)) });
const keyless = () => new AtRest({ env: {}, warn: () => {} });
const factsFile = (d: string) => path.join(d, "memory", "facts.json");
const run = (id: string) => ({ id, score: { goal: id }, verdict: { passed: true, summary: "ok" }, evidence: [] }) as unknown as Run;

describe("local stores never overwrite data they cannot read", () => {
  it.each([
    ["a different key", keyed],
    ["no key", keyless],
  ])("keeps a sealed file when opened with %s", async (_, other) => {
    const d = await dir();
    await new MemoryStore(d, keyed()).remember({ text: "precious" });
    const before = await readFile(factsFile(d));
    await expect(new MemoryStore(d, other()).remember({ text: "new" })).rejects.toThrow();
    expect(await readFile(factsFile(d))).toEqual(before);
  });

  it("keeps a damaged file, and recovers once it is repaired", async () => {
    const d = await dir();
    await mkdir(path.dirname(factsFile(d)), { recursive: true });
    await writeFile(factsFile(d), '{"version":1,"facts":[{"id"');
    const store = new MemoryStore(d);
    await expect(store.remember({ text: "new" })).rejects.toThrow(/left untouched/);
    expect(await readFile(factsFile(d), "utf8")).toBe('{"version":1,"facts":[{"id"');
    await writeFile(factsFile(d), '{"version":1,"facts":[]}');
    await store.remember({ text: "new" });
    expect(await store.all("local")).toHaveLength(1);
  });

  it("treats an empty file as an empty store", async () => {
    const d = await dir();
    await mkdir(path.dirname(factsFile(d)), { recursive: true });
    await writeFile(factsFile(d), "");
    expect(await new MemoryStore(d).all("local")).toEqual([]);
  });

  it("the activity trail never throws, and leaves the unreadable file alone", async () => {
    const d = await dir();
    const file = path.join(d, "activity", "activity.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "garbage");
    await expect(new ActivityLog(d).record({ kind: "run.started", text: "x" })).resolves.toBeTruthy();
    expect(await readFile(file, "utf8")).toBe("garbage");
  });
});

describe("concurrent writes", () => {
  it("keeps every fact when many arrive at once on a fresh store", async () => {
    const d = await dir();
    await new MemoryStore(d).remember({ text: "first" });
    const store = new MemoryStore(d);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.remember({ text: `fact ${i}` })));
    expect(await new MemoryStore(d).all("local")).toHaveLength(21);
    expect(await readdir(path.join(d, "memory"))).toEqual(["facts.json"]);
  });

  it("chains every receipt when runs finish together, across ledger instances", async () => {
    const d = await dir();
    await Promise.all(Array.from({ length: 10 }, (_, i) => new ReceiptLedger(d).append(run(`run_${i}`))));
    expect(await new ReceiptLedger(d).verify()).toEqual({ ok: true, length: 10 });
  });

  it("seals the receipt ledger when a key is configured", async () => {
    const d = await dir();
    const rest = keyed();
    await new ReceiptLedger(d, rest).append(run("run_secretgoal"));
    expect(await readFile(path.join(d, "receipts.json"), "utf8")).not.toContain("secretgoal");
    expect(await new ReceiptLedger(d, rest).verify()).toEqual({ ok: true, length: 1 });
  });

  it("keeps every schedule added at the same moment", async () => {
    const store = new ScheduleStore(await dir());
    await Promise.all(["a", "b", "c", "d"].map((name) => store.upsert(validateSchedule({ name, score: "s", everyMinutes: 5 }))));
    expect((await store.list()).map((s) => s.name).sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("scheduler tick", () => {
  it("does not undo schedules added or removed while runs are starting", async () => {
    const store = new ScheduleStore(await dir());
    const make = (name: string) => validateSchedule({ name, score: "s", everyMinutes: 5 });
    await store.upsert(make("fires"));
    await store.upsert({ ...make("doomed"), enabled: false });
    const architect = {
      isActive: () => false,
      prepare: async () => {
        await store.remove("doomed");
        await store.upsert(make("added"));
        return { id: "run_1" };
      },
      perform: async () => {},
    };
    const library = { get: async () => ({ score: {} }) };
    const scheduler = new Scheduler(architect as never, library as never, store, () => {});
    expect(await scheduler.tick()).toEqual(["run_1"]);
    const after = await store.list();
    expect(after.map((s) => s.name).sort()).toEqual(["added", "fires"]);
    expect(after.find((s) => s.name === "fires")?.lastRunId).toBe("run_1");
  });
});
