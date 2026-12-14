import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDue, ScheduleStore, validateSchedule, type Schedule } from "../src/schedules.js";

// Times without a zone are local, as `dailyAt` is.
const at = (time: string, day = "2026-12-14") => new Date(`${day}T${time}`);
const daily = (dailyAt: string, extra: Partial<Schedule> = {}) => validateSchedule({ name: "d", score: "s", dailyAt, ...extra });

let dir: string;
let store: ScheduleStore;
const saved = async () => (await store.list())[0]!;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "daily-"));
  store = new ScheduleStore(dir);
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe("daily schedules", () => {
  it("does not run at once when saved after today's time", async () => {
    vi.setSystemTime(at("18:00:00"));
    await store.upsert(daily("09:00"));
    expect(isDue(await saved(), at("18:00:30"))).toBe(false);
    expect(isDue(await saved(), at("08:59:00", "2026-12-15"))).toBe(false);
    expect(isDue(await saved(), at("09:00:00", "2026-12-15"))).toBe(true);
  });

  it("runs today when saved before the time, or during its minute", async () => {
    vi.setSystemTime(at("08:00:00"));
    await store.upsert(daily("09:00"));
    expect(isDue(await saved(), at("09:00:10"))).toBe(true);
    vi.setSystemTime(at("09:00:40"));
    await store.remove("d");
    await store.upsert(daily("09:00"));
    expect(isDue(await saved(), at("09:00:50"))).toBe(true);
  });

  it("still catches up a missed time when other details are edited", async () => {
    vi.setSystemTime(at("08:00:00"));
    await store.upsert(daily("09:00"));
    vi.setSystemTime(at("10:00:00"));
    await store.upsert(daily("09:00", { budgetUsd: 2 }));
    expect(isDue(await saved(), at("10:00:30"))).toBe(true);
  });

  it("waits for the next time after the time is changed or the schedule is switched back on", async () => {
    vi.setSystemTime(at("08:00:00"));
    await store.upsert(daily("17:00"));
    vi.setSystemTime(at("18:00:00"));
    await store.upsert(daily("09:00"));
    expect(isDue(await saved(), at("18:00:30"))).toBe(false);

    vi.setSystemTime(at("08:00:00", "2026-12-15"));
    await store.upsert(daily("09:00", { enabled: false }));
    vi.setSystemTime(at("12:00:00", "2026-12-15"));
    await store.upsert(daily("09:00"));
    expect(isDue(await saved(), at("12:00:30", "2026-12-15"))).toBe(false);
    expect(isDue(await saved(), at("09:00:00", "2026-12-16"))).toBe(true);
  });
});
