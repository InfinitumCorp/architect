import { ScoreLibrary } from "../library.js";
import { ScheduleStore, type Schedule } from "../schedules.js";
import { InputError, NotFoundError } from "../policy.js";
import { safeRel, type RunStoreLike } from "../store.js";
import type { Run, RunEvent } from "../types.js";

/** The part of Durable Object storage this store uses. */
export interface KvStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  list<T>(opts: { prefix: string; limit?: number; reverse?: boolean }): Promise<Map<string, T>>;
}

/**
 * Stopgap store for the Worker until SUPABASE_SERVICE_ROLE_KEY is set: runs live in the
 * Conductor Durable Object's own storage. Supabase remains the system of record.
 */
export class DurableRunStore implements RunStoreLike {
  readonly root = "durable-object";
  private seq = 0;

  constructor(private storage: KvStorage) {}

  runDir(runId: string) {
    if (!/^run_[a-z0-9]+$/i.test(runId)) throw new InputError(`invalid run id ${runId}`);
    return `${this.root}/${runId}`;
  }

  async save(run: Run) {
    this.runDir(run.id);
    await this.storage.put(`run:${run.id}`, JSON.parse(JSON.stringify(run)));
  }

  async load(runId: string): Promise<Run> {
    const run = await this.storage.get<Run>(`run:${this.runDir(runId).split("/")[1]}`);
    if (!run) throw new NotFoundError(`run ${runId} not found`);
    return run;
  }

  async exists(runId: string) {
    return (await this.storage.get(`run:${runId}`)) !== undefined;
  }

  async appendEvent(ev: RunEvent) {
    const key = `ev:${ev.runId}:${Date.now().toString().padStart(15, "0")}:${String(this.seq++).padStart(6, "0")}`;
    await this.storage.put(key, ev);
  }

  async events(runId: string): Promise<RunEvent[]> {
    return [...(await this.storage.list<RunEvent>({ prefix: `ev:${runId}:` })).values()];
  }

  async list(limit = 50, owner?: string): Promise<Run[]> {
    const all = [...(await this.storage.list<Run>({ prefix: "run:" })).values()];
    const runs = owner === undefined ? all : all.filter((r) => r.owner === owner);
    return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  async putFile(runId: string, rel: string, data: Uint8Array | string) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    await this.storage.put(`file:${runId}:${safeRel(rel)}`, bytes);
  }

  async getFile(runId: string, rel: string): Promise<Uint8Array> {
    const data = await this.storage.get<Uint8Array>(`file:${runId}:${safeRel(rel)}`);
    if (!data) throw new Error(`file ${rel} not found for ${runId}`);
    return data;
  }
}

/** Under the 2 MB a Durable Object value may hold. */
const MAX_SCORE_BYTES = 1_000_000;

/** Saved Scores of the hosted Worker, kept in the Conductor Durable Object's own storage. */
export class DurableScoreLibrary extends ScoreLibrary {
  constructor(private storage: KvStorage & { delete(key: string): Promise<unknown> }) {
    super("durable-object/scores");
  }

  private key(name: string) {
    this.checkName(name);
    return `score:${name}`;
  }

  protected override async write(name: string, text: string) {
    if (new TextEncoder().encode(text).byteLength > MAX_SCORE_BYTES) throw new InputError("this Score is too large to save here (1 MB at most)");
    await this.storage.put(this.key(name), text);
  }

  protected override async read(name: string) {
    return (await this.storage.get<string>(this.key(name))) ?? null;
  }

  protected override async names() {
    return [...(await this.storage.list<string>({ prefix: "score:" })).keys()].map((k) => k.slice("score:".length));
  }

  protected override async erase(name: string) {
    await this.storage.delete(this.key(name));
  }
}

const MAX_SCHEDULES = 50;

/** Autopilot schedules of the hosted Worker, kept in the Conductor Durable Object's own storage. */
export class DurableScheduleStore extends ScheduleStore {
  constructor(private storage: KvStorage) {
    super("durable-object");
  }

  override async list(): Promise<Schedule[]> {
    return (await this.storage.get<Schedule[]>("schedules")) ?? [];
  }

  override async saveAll(all: Schedule[]) {
    if (all.length > MAX_SCHEDULES) throw new InputError(`at most ${MAX_SCHEDULES} schedules; remove one first`);
    const plain = JSON.stringify(all);
    if (new TextEncoder().encode(plain).byteLength > MAX_SCORE_BYTES) throw new InputError("the schedules are too large to save here (1 MB at most)");
    await this.storage.put("schedules", JSON.parse(plain));
  }
}
