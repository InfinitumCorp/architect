/**
 * Routines — the scheduled / recurring kind of OpenBot capability: a saved task that an agent runs on
 * an interval, or that the person runs on demand. A routine names a task (which may itself invoke a
 * saved skill with a slash command), optionally staffs it with a SCALVS agent, and carries an interval
 * in minutes. Routines are keyed to the Cumulus://ID owner.
 *
 * Storage is a per-data-directory JSON silo (mirroring src/memory.ts and the HRVST collector) — no
 * production host or secret is invented. Automatic ticking is OFF unless the server is explicitly told
 * to tick (ARCHITECT_ROUTINES_TICK), so nothing runs on its own unasked; "run now" always works.
 */
import { capPerOwner } from "./fs-safe.js";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedList, writeSealedText, type AtRest } from "./crypto/atrest.js";

export interface Routine {
  id: string;
  owner: string;
  name: string;
  /** The task to run (may begin with a saved skill's /command). */
  task: string;
  /** SCALVS agent id to staff it with, or undefined for a plain run. */
  agent?: string;
  /** Interval in minutes; 0/undefined means on-demand only (no automatic tick). */
  everyMinutes?: number;
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string;
  /** When the next automatic run is due (set when enabled with an interval). */
  nextRunAt?: string;
}

const MAX_ROUTINES = 1_000;
const MIN_INTERVAL = 5; // minutes — a floor so a routine can't hammer the engine

export class RoutineStore {
  private file: string;
  private loading?: Promise<void>;
  private routines: Routine[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "routines", "routines.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<Routine>(this.rest, this.file, "routines", "routines", "routines").then(
      (list) => {
        this.routines = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.routines = capPerOwner(this.routines, MAX_ROUTINES);
    await writeSealedText(this.rest, this.file, "routines", "routines", JSON.stringify({ version: 1, routines: this.routines }, null, 2));
  }

  private static clampInterval(m: unknown): number | undefined {
    const n = Math.floor(Number(m));
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Math.max(MIN_INTERVAL, Math.min(n, 60 * 24 * 7));
  }

  /** Save a routine: a new name for this owner adds one; an existing id (or same name) updates it. */
  async save(input: {
    owner?: string; id?: string; name: string; task: string; agent?: string; everyMinutes?: number; enabled?: boolean;
  }): Promise<Routine> {
    await this.load();
    const owner = input.owner || "local";
    const name = String(input.name ?? "").trim().slice(0, 120);
    const taskText = String(input.task ?? "").trim().slice(0, 8_000);
    if (!name) throw new Error("a routine needs a name");
    if (!taskText) throw new Error("a routine needs a task");
    const every = RoutineStore.clampInterval(input.everyMinutes);
    const enabled = input.enabled !== false;
    const existing = this.routines.find((r) => (input.id ? r.id === input.id : r.name === name) && r.owner === owner);
    const base = existing ?? {
      id: `rtn_${randomUUID().slice(0, 12)}`,
      owner,
      createdAt: new Date().toISOString(),
    } as Routine;
    // Editing the task or name keeps the schedule: resetting it on every save would let a routine
    // edited more often than its interval never run. A new interval or re-enabling starts afresh.
    const keepSchedule = existing?.enabled && enabled && existing.everyMinutes === every && existing.nextRunAt;
    const routine: Routine = {
      ...base,
      owner,
      name,
      task: taskText,
      agent: input.agent || undefined,
      everyMinutes: every,
      enabled,
      nextRunAt: !enabled || !every ? undefined : keepSchedule ? existing.nextRunAt : new Date(Date.now() + every * 60_000).toISOString(),
    };
    if (existing) Object.assign(existing, routine);
    else this.routines.push(routine);
    await this.persist();
    return existing ?? routine;
  }

  async remove(owner: string, id: string): Promise<{ removed: boolean }> {
    await this.load();
    const before = this.routines.length;
    this.routines = this.routines.filter((r) => !(r.id === id && r.owner === owner));
    const removed = this.routines.length < before;
    if (removed) await this.persist();
    return { removed };
  }

  async list(owner: string): Promise<Routine[]> {
    await this.load();
    return this.routines.filter((r) => r.owner === owner).reverse();
  }

  async get(owner: string, id: string): Promise<Routine | undefined> {
    await this.load();
    return this.routines.find((r) => r.id === id && r.owner === owner);
  }

  async listAll(): Promise<Routine[]> {
    await this.load();
    return this.routines.slice().reverse();
  }

  /** Enabled routines with an interval whose next run is due at `now`. Used by the optional ticker. */
  async due(now = Date.now()): Promise<Routine[]> {
    await this.load();
    return this.routines.filter((r) => r.enabled && r.everyMinutes && r.nextRunAt && new Date(r.nextRunAt).getTime() <= now);
  }

  /** Record that a routine ran, and schedule the next automatic run when it has an interval. */
  async markRan(id: string, at = Date.now()): Promise<void> {
    await this.load();
    const r = this.routines.find((x) => x.id === id);
    if (!r) return;
    r.lastRunAt = new Date(at).toISOString();
    r.nextRunAt = r.enabled && r.everyMinutes ? new Date(at + r.everyMinutes * 60_000).toISOString() : undefined;
    await this.persist();
  }
}
