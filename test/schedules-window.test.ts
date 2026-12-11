import { describe, expect, it } from "vitest";
import { inWindow, isDue, validateSchedule, type Schedule } from "../src/schedules.js";

const base: Schedule = {
  name: "quotes",
  score: "supplier-quote",
  everyMinutes: 30,
  inputs: {},
  autonomy: "autopilot",
  enabled: true,
};

describe("schedule office hours", () => {
  it("a schedule without a window is always in window", () => {
    expect(inWindow(base, new Date("2026-12-06T03:00:00"))).toBe(true);
  });

  it("weekday lists gate the day; times gate the hour", () => {
    const weekdays = { ...base, window: { days: [1, 2, 3, 4, 5] } };
    expect(inWindow(weekdays, new Date("2026-12-07T09:00:00"))).toBe(true); // Monday
    expect(inWindow(weekdays, new Date("2026-12-06T09:00:00"))).toBe(false); // Sunday

    const hours = { ...base, window: { from: "09:00", to: "17:00" } };
    expect(inWindow(hours, new Date("2026-12-07T16:59:00"))).toBe(true);
    expect(inWindow(hours, new Date("2026-12-07T17:00:00"))).toBe(false); // to is exclusive
    expect(inWindow(hours, new Date("2026-12-07T08:59:00"))).toBe(false);
  });

  it("a span past midnight wraps (office hours ending after the day rolls over)", () => {
    const night = { ...base, window: { from: "22:00", to: "06:00" } };
    expect(inWindow(night, new Date("2026-12-07T23:30:00"))).toBe(true);
    expect(inWindow(night, new Date("2026-12-08T02:00:00"))).toBe(true);
    expect(inWindow(night, new Date("2026-12-08T07:00:00"))).toBe(false);
  });

  it("isDue respects both the interval and the window", () => {
    const s = validateSchedule({
      name: "daytime",
      score: "supplier-quote",
      everyMinutes: 60,
      window: { days: [1], from: "09:00", to: "10:00" },
      inputs: {},
      autonomy: "autopilot",
      enabled: true,
    });
    const mondayEarly = new Date("2026-12-07T09:30:00");
    const sunday = new Date("2026-12-06T09:30:00");
    // Nothing has run yet: due inside the window on Monday, not on Sunday.
    expect(isDue({ ...s }, mondayEarly)).toBe(true);
    expect(isDue({ ...s }, sunday)).toBe(false);
    // Recently run: not due even inside the window.
    const justRan: Schedule = { ...s, lastRunAt: "2026-12-07T09:15:00" };
    expect(isDue(justRan, mondayEarly)).toBe(false);
    expect(isDue(justRan, new Date("2026-12-07T10:15:00"))).toBe(false); // 10:15 is outside the window
  });

  it("validates windows strictly and normalizes them", () => {
    expect(() => validateSchedule({ ...base, window: { from: "09:00" } })).toThrow(/both from and to/);
    expect(() => validateSchedule({ ...base, window: { from: "9am", to: "17:00" } })).toThrow(/HH:MM/);
    expect(() => validateSchedule({ ...base, window: { from: "09:00", to: "09:00" } })).toThrow(/must differ/);
    expect(() => validateSchedule({ ...base, window: { days: [7] } })).toThrow(/0=Sunday/);

    const clean = validateSchedule({ ...base, window: { days: [3, 1, 3], from: "22:00", to: "06:00" } });
    expect(clean.window).toEqual({ days: [1, 3], from: "22:00", to: "06:00" });

    // Existing schedules without a window keep loading untouched.
    expect(validateSchedule({ ...base }).window).toBeUndefined();
  });
});
