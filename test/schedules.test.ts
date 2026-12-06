import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isDue, validateSchedule, ScheduleStore, Scheduler } from "../src/schedules.js";

const base = { name: "nightly", score: "s", inputs: {}, autonomy: "autopilot" as const, enabled: true };

describe("schedules", () => {
  it("isDue: interval schedules", () => {
    const t = new Date("2026-01-01T10:00:00Z");
    expect(isDue({ ...base, everyMinutes: 10 }, t)).toBe(true);
    expect(isDue({ ...base, everyMinutes: 10, lastRunAt: "2026-01-01T09:55:00Z" }, t)).toBe(false);
    expect(isDue({ ...base, everyMinutes: 10, lastRunAt: "2026-01-01T09:50:00Z" }, t)).toBe(true);
    expect(isDue({ ...base, everyMinutes: 10, enabled: false }, t)).toBe(false);
  });

  it("isDue: daily schedules fire once after the slot", () => {
    const at = new Date(2026, 0, 1, 10, 0, 0);
    expect(isDue({ ...base, dailyAt: "09:00" }, at)).toBe(true);
    expect(isDue({ ...base, dailyAt: "11:00" }, at)).toBe(false);
    expect(isDue({ ...base, dailyAt: "09:00", lastRunAt: new Date(2026, 0, 1, 9, 5).toISOString() }, at)).toBe(false);
    expect(isDue({ ...base, dailyAt: "09:00", lastRunAt: new Date(2025, 11, 31, 9, 5).toISOString() }, at)).toBe(true);
  });

  it("validateSchedule enforces rules and fills defaults", () => {
    expect(() => validateSchedule({ ...base, name: "Bad Name", everyMinutes: 10 })).toThrow();
    expect(() => validateSchedule({ name: "a", everyMinutes: 10 })).toThrow(/Score/);
    expect(() => validateSchedule({ ...base })).toThrow(/exactly one/);
    expect(() => validateSchedule({ ...base, everyMinutes: 10, dailyAt: "09:00" })).toThrow(/exactly one/);
    expect(() => validateSchedule({ ...base, everyMinutes: 1 })).toThrow(/at least 5/);
    expect(() => validateSchedule({ ...base, dailyAt: "25:00" })).toThrow(/HH:MM/);
    const ok = validateSchedule({ name: "a", score: "s", dailyAt: "07:30" });
    expect(ok).toMatchObject({ autonomy: "autopilot", enabled: true, inputs: {} });
  });

  it("store round-trips, upserts and removes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "arch-sch-"));
    try {
      const store = new ScheduleStore(path.join(dir, "d"));
      expect(await store.list()).toEqual([]);
      await store.upsert({ ...base, everyMinutes: 10 });
      await store.upsert({ ...base, everyMinutes: 20 });
      expect((await store.list()).map((s) => s.everyMinutes)).toEqual([20]);
      await store.remove("nightly");
      expect(await store.list()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Scheduler starts due runs, skips active ones, and does not retry broken schedules", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "arch-sch-"));
    try {
      const store = new ScheduleStore(dir);
      await store.saveAll([{ ...base, everyMinutes: 5 }, { ...base, name: "broken", score: "gone", everyMinutes: 5 }]);
      const performed: string[] = [];
      const architect: any = {
        isActive: () => false,
        prepare: async () => ({ id: "run1" }),
        perform: async (r: any) => void performed.push(r.id),
      };
      const library: any = { get: async (n: string) => { if (n === "gone") throw new Error("missing"); return { score: {} }; } };
      const logs: string[] = [];
      const sch = new Scheduler(architect, library, store, (m) => logs.push(m));
      expect(await sch.tick()).toEqual(["run1"]);
      expect(performed).toEqual(["run1"]);
      const saved = await store.list();
      expect(saved.every((s) => s.lastRunAt)).toBe(true);
      expect(logs.some((l) => l.includes("could not start"))).toBe(true);
      expect(await sch.tick()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
