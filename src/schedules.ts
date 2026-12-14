import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Architect } from "./architect.js";
import { readSealedText, writeSealedText, type AtRest } from "./crypto/atrest.js";
import type { ScoreLibrary } from "./library.js";
import { withFileLock } from "./fs-safe.js";
import { InputError, now, permissionLimit } from "./policy.js";
import type { Autonomy, Permission, Run } from "./types.js";

/**
 * Autopilot schedules: recurring work run from a saved Score, within standing permissions
 * and a per-run spending limit. A schedule may also carry office hours: it then fires only
 * inside its weekly window (for example weekdays 09:00–17:00 in server-local time).
 */
export interface ScheduleWindow {
  /** Weekdays 0=Sunday…6=Saturday the schedule may fire on. Absent = every day. */
  days?: number[];
  /** Earliest local time of day, HH:MM. Paired with `to`; a span may wrap past midnight. */
  from?: string;
  /** Latest local time of day, exclusive, HH:MM. */
  to?: string;
}

export interface Schedule {
  name: string;
  /** Saved Score to play. */
  score: string;
  /** Run every N minutes… */
  everyMinutes?: number;
  /** …or once a day at HH:MM (server local time). */
  dailyAt?: string;
  /** Office hours: only start runs inside this weekly window. */
  window?: ScheduleWindow;
  inputs: Record<string, string>;
  autonomy: Autonomy;
  budgetUsd?: number;
  /** Limit on what each run may do: it narrows the Score's permissions, never widens them. Absent = no extra limit. */
  permissions?: Permission[];
  enabled: boolean;
  /** Cumulus ID of the signed-in person who saved it; its runs are theirs. Set by the server, never by the client. */
  owner?: string;
  lastRunAt?: string;
  lastRunId?: string;
  /** When the daily time was last set: an earlier time that day is not owed. Set by the store. */
  dailySetAt?: string;
}

/** True when `at` falls inside the schedule's window (or the schedule has none). */
export function inWindow(s: Schedule, at: Date): boolean {
  const w = s.window;
  if (!w) return true;
  const onDay = (day: number) => !w.days?.length || w.days.includes(day);
  if (!w.from || !w.to) return onDay(at.getDay());
  const [fh, fm] = w.from.split(":").map(Number);
  const [th, tm] = w.to.split(":").map(Number);
  const f = fh! * 60 + fm!;
  const t = th! * 60 + tm!;
  const m = at.getHours() * 60 + at.getMinutes();
  if (f <= t) return onDay(at.getDay()) && m >= f && m < t;
  // A span past midnight belongs to the day it started on: Friday 22:00–06:00 includes Saturday 02:00.
  if (m >= f) return onDay(at.getDay());
  return m < t && onDay((at.getDay() + 6) % 7);
}

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * Parse "mon,wed" / "monday,friday" / "1,5". An unknown day is an error: silently dropping it
 * could leave no day limit at all, and the schedule would then run every day.
 */
export function parseWeekdays(list: string): number[] {
  return list
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
    .map((d) => {
      const n = /^[0-6]$/.test(d) ? Number(d) : DAY_NAMES.findIndex((name) => name === d || name.slice(0, 3) === d);
      if (n < 0) throw new InputError(`unknown weekday "${d}" (use sun,mon,…,sat or 0-6)`);
      return n;
    });
}

export function isDue(s: Schedule, at: Date): boolean {
  if (!s.enabled || !inWindow(s, at)) return false;
  const last = s.lastRunAt ? new Date(s.lastRunAt) : undefined;
  if (s.everyMinutes) {
    return !last || at.getTime() - last.getTime() >= s.everyMinutes * 60_000;
  }
  if (s.dailyAt) {
    const [h, m] = s.dailyAt.split(":").map(Number);
    const slot = new Date(at);
    slot.setHours(h!, m!, 0, 0);
    if (at < slot) return false;
    if (s.dailySetAt) {
      const set = new Date(s.dailySetAt);
      set.setSeconds(0, 0); // saved during the minute itself still counts
      if (slot < set) return false;
    }
    return !last || last < slot;
  }
  return false;
}

export function validateSchedule(s: Partial<Schedule>): Schedule {
  if (!s.name || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(s.name)) throw new InputError("schedule name: lowercase letters, digits, dashes");
  if (!s.score) throw new InputError("schedule needs a saved Score name");
  if (!s.everyMinutes === !s.dailyAt) throw new InputError("give exactly one of everyMinutes or dailyAt");
  if (s.everyMinutes !== undefined && (!Number.isFinite(s.everyMinutes) || s.everyMinutes < 5)) {
    throw new InputError("everyMinutes must be at least 5");
  }
  if (s.dailyAt && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.dailyAt)) throw new InputError("dailyAt must be HH:MM");
  if (s.window) {
    const w = s.window;
    if (w.days?.length) {
      if (w.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new InputError("window.days must be weekday numbers 0=Sunday…6=Saturday");
    }
    if (!!w.from !== !!w.to) throw new InputError("window needs both from and to, or neither");
    for (const t of [w.from, w.to]) {
      if (t && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new InputError(`window time "${t}" must be HH:MM`);
    }
    if (w.from && w.from === w.to) throw new InputError('window from and to must differ (use no window for "any time")');
  }
  return {
    name: s.name,
    score: s.score,
    everyMinutes: s.everyMinutes,
    dailyAt: s.dailyAt,
    window: s.window ? { ...(s.window.days?.length ? { days: [...new Set(s.window.days)].sort() } : {}), ...(s.window.from && s.window.to ? { from: s.window.from, to: s.window.to } : {}) } : undefined,
    inputs: s.inputs ?? {},
    autonomy: s.autonomy ?? "autopilot",
    budgetUsd: s.budgetUsd,
    permissions: permissionLimit(s.permissions),
    enabled: s.enabled ?? true,
    owner: s.owner,
    lastRunAt: s.lastRunAt,
    lastRunId: s.lastRunId,
    dailySetAt: s.dailySetAt,
  };
}

/**
 * The schedule in a `POST /v1/schedules` body. Office hours that cannot be read are an error:
 * dropping them would leave the schedule with no limit, so it would run at any time.
 */
export function scheduleFromRequest(b: Record<string, unknown>, server: { owner?: string; budgetUsd?: number }): Schedule {
  const object = (v: unknown, name: string): Record<string, unknown> | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "object" || Array.isArray(v)) throw new InputError(`${name} must be an object`);
    return v as Record<string, unknown>;
  };
  const w = object(b.window, "window");
  let window: ScheduleWindow | undefined;
  if (w) {
    if (w.days !== undefined && !Array.isArray(w.days)) throw new InputError("window.days must be a list of weekday numbers 0=Sunday…6=Saturday");
    for (const key of ["from", "to"]) {
      if (w[key] !== undefined && typeof w[key] !== "string") throw new InputError(`window.${key} must be HH:MM`);
    }
    window = {
      days: (w.days as unknown[] | undefined)?.map((d) => (typeof d === "number" || (typeof d === "string" && d.trim()) ? Number(d) : NaN)),
      from: w.from as string | undefined,
      to: w.to as string | undefined,
    };
  }
  const inputs = object(b.inputs, "inputs");
  return validateSchedule({
    name: String(b.name ?? ""),
    score: String(b.score ?? ""),
    everyMinutes: b.everyMinutes !== undefined ? Number(b.everyMinutes) : undefined,
    dailyAt: b.dailyAt ? String(b.dailyAt) : undefined,
    window,
    inputs: inputs && Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, String(v)])),
    autonomy: (["rehearsal", "accompaniment", "autopilot"] as unknown[]).includes(b.autonomy) ? (b.autonomy as Autonomy) : undefined,
    budgetUsd: server.budgetUsd,
    permissions: b.permissions as Permission[] | undefined, // checked by validateSchedule
    enabled: b.enabled === undefined ? true : b.enabled === true,
    owner: server.owner,
  });
}

export class ScheduleStore {
  readonly file: string;
  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(dataDir, "schedules.json");
  }
  async list(): Promise<Schedule[]> {
    const raw = await readSealedText(this.rest, this.file, "schedules", "schedules");
    if (raw === null) return [];
    return JSON.parse(raw) as Schedule[];
  }
  async saveAll(all: Schedule[]) {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeSealedText(this.rest, this.file, "schedules", "schedules", JSON.stringify(all, null, 2));
  }
  /** Read, change and write as one unit, so concurrent edits do not undo each other. */
  update(change: (all: Schedule[]) => Schedule[]): Promise<void> {
    return withFileLock(`schedules:${this.file}`, async () => this.saveAll(change(await this.list())));
  }
  /**
   * Editing a schedule keeps its run history, so it does not fire again or overlap its own run.
   * A new daily time, or switching a schedule back on, waits for the next such time.
   */
  async upsert(s: Schedule) {
    await this.update((all) => {
      const old = all.find((x) => x.name === s.name);
      const kept = { ...s, lastRunAt: s.lastRunAt ?? old?.lastRunAt, lastRunId: s.lastRunId ?? old?.lastRunId };
      const unchanged = old && old.dailyAt === s.dailyAt && (old.enabled || !s.enabled);
      kept.dailySetAt = s.dailyAt ? (unchanged ? old.dailySetAt : now()) : undefined;
      return [...all.filter((x) => x.name !== s.name), kept];
    });
  }
  async remove(name: string) {
    await this.update((all) => all.filter((x) => x.name !== name));
  }
}

/** Ticks inside `architect serve` (or the hosted Worker's alarm) and starts due schedules. Never overlaps runs of the same schedule. */
export class Scheduler {
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private architect: Architect,
    private library: ScoreLibrary,
    private store: ScheduleStore,
    private log: (msg: string) => void = (m) => console.log(`[architect schedule] ${m}`),
    /** How a due run is performed; it must not block the tick. */
    private launch: (run: Run) => void = (run) => void architect.perform(run).catch((err) => this.log(`${run.id} failed: ${err}`)),
  ) {}

  start(intervalMs = 30_000) {
    // An unreadable schedules file must be reported, not crash the server.
    const run = () => void this.tick().catch((err) => this.log(`tick failed: ${err instanceof Error ? err.message : err}`));
    this.timer = setInterval(run, intervalMs);
    run();
  }

  stop() {
    clearInterval(this.timer);
  }

  async tick(at = new Date()): Promise<string[]> {
    if (this.ticking) return [];
    this.ticking = true;
    const started: string[] = [];
    const fired = new Map<string, Pick<Schedule, "lastRunAt" | "lastRunId">>();
    try {
      const all = await this.store.list();
      for (const s of all) {
        if (!isDue(s, at)) continue;
        if (s.lastRunId && this.architect.isActive(s.lastRunId)) continue;
        try {
          const saved = await this.library.get(s.score);
          const run = await this.architect.prepare(saved.score, {
            inputs: s.inputs,
            autonomy: s.autonomy,
            budgetUsd: s.budgetUsd,
            permissions: s.permissions,
            source: `schedule:${s.name}`,
            owner: s.owner,
          });
          fired.set(s.name, { lastRunAt: now(), lastRunId: run.id });
          started.push(run.id);
          this.log(`${s.name} → ${run.id}`);
          this.launch(run);
        } catch (err) {
          fired.set(s.name, { lastRunAt: now(), lastRunId: s.lastRunId }); // do not retry a broken schedule every tick
          this.log(`${s.name} could not start: ${err instanceof Error ? err.message : err}`);
        }
      }
      // Starting runs takes a while (planning); record only what changed, on the current list,
      // so a schedule added, edited or removed meanwhile stays that way.
      if (fired.size) {
        await this.store.update((current) => current.map((s) => ({ ...s, ...fired.get(s.name) })));
      }
    } finally {
      this.ticking = false;
    }
    return started;
  }
}
