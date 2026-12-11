import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cooldownFor } from "../src/brains/google.js";
import { ModelCallError } from "../src/brains/openai.js";
import { publicDownload } from "../src/downloads.js";
import { ScoreLibrary, digestOf } from "../src/library.js";
import { ScheduleStore, inWindow, parseWeekdays, validateSchedule } from "../src/schedules.js";
import { SupabaseRunStore } from "../src/stores/supabase.js";
import type { Run, Score } from "../src/types.js";
import { sumUsage } from "../src/usage.js";

describe("schedules", () => {
  it("accepts a days-only window", () => {
    expect(validateSchedule({ name: "x", score: "y", dailyAt: "09:00", window: { days: [1, 3] } }).window).toEqual({ days: [1, 3] });
  });

  it("counts the hours after midnight as the day the window opened", () => {
    const s = validateSchedule({ name: "x", score: "y", everyMinutes: 60, window: { days: [5], from: "22:00", to: "06:00" } });
    expect(inWindow(s, new Date("2026-12-11T23:00:00"))).toBe(true); // Friday night
    expect(inWindow(s, new Date("2026-12-12T02:00:00"))).toBe(true); // Saturday early, still Friday's window
    expect(inWindow(s, new Date("2026-12-11T02:00:00"))).toBe(false); // that was Thursday's
  });

  it("parses weekday names and refuses unknown ones", () => {
    expect(parseWeekdays("mon, Friday,0")).toEqual([1, 5, 0]);
    expect(() => parseWeekdays("mon,fryday")).toThrow(/fryday/);
    expect(() => parseWeekdays("9")).toThrow(/unknown weekday/);
  });

  it("keeps the run history when a schedule is edited", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "sched-"));
    try {
      const store = new ScheduleStore(dir);
      const s = validateSchedule({ name: "x", score: "y", dailyAt: "09:00" });
      await store.upsert({ ...s, lastRunAt: "2026-12-11T09:00:00.000Z", lastRunId: "run_1" });
      await store.upsert({ ...s, budgetUsd: 3 });
      expect(await store.list()).toMatchObject([{ budgetUsd: 3, lastRunAt: "2026-12-11T09:00:00.000Z", lastRunId: "run_1" }]);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("Score import", () => {
  it("keeps the host limits", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lib-"));
    try {
      const score: Score = {
        id: "score_h",
        goal: "g",
        summary: "s",
        inputs: {},
        permissions: ["workspace.read"],
        steps: [{ id: "s1", title: "t", instruction: "i", instruments: ["workspace"], checkpoint: false }],
        successCriteria: ["c"],
        hosts: { allow: ["example.com"] },
        createdAt: "",
      };
      const saved = await new ScoreLibrary(dir).import({ name: "limited", description: "d", score, digest: digestOf(score) });
      expect(saved.score.hosts).toEqual({ allow: ["example.com"] });
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("Gemini cooldown", () => {
  it("benches for a day only when the quota is zero", () => {
    const perMinute = new ModelCallError("HTTP 429 You exceeded your current quota, please check your plan and billing details. limit: 15", 429);
    expect(cooldownFor(perMinute, 30_000)).toBe(30_000);
    expect(cooldownFor(new ModelCallError("HTTP 429 quota exceeded, limit: 0", 429), 30_000)).toBe(86_400_000);
  });
});

describe("usage across retries", () => {
  it("adds tokens and cost", () => {
    const one = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, costUsd: 0.5 };
    expect(sumUsage(sumUsage(undefined, one), one)).toEqual({ inputTokens: 20, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 0, costUsd: 1 });
    const { costUsd: _, ...unpriced } = one;
    expect(sumUsage(unpriced, unpriced)).not.toHaveProperty("costUsd");
  });
});

describe("hosted storage", () => {
  it("removes text jsonb cannot hold", async () => {
    let sent = "";
    const store = new SupabaseRunStore({
      call: async (_fn, args) => {
        sent = JSON.stringify(args);
        return null;
      },
    });
    await store.save({ id: "run_a", note: "nul\u0000 half\ud83d whole\ud83d\ude00" } as unknown as Run);
    const note = (JSON.parse(sent) as { p_run: { note: string } }).p_run.note;
    expect(note).toBe("nul\ufffd half\ufffd whole\ud83d\ude00");
  });
});

describe("public downloads", () => {
  it("answers 400 to a malformed escape instead of throwing", async () => {
    const res = await publicDownload(new Request("https://x.test/download/%E0%A4%A"), {} as never);
    expect(res?.status).toBe(400);
  });
});
