import { appendFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AtRest } from "./crypto/atrest.js";
import type { Run, RunEvent } from "./types.js";
import { NotFoundError } from "./policy.js";
import { withFileLock } from "./fs-safe.js";

/**
 * File-backed run store. Every action is checkpointed here, which is what makes
 * Recover (resume after a failed step) and Handoff (package state for a person) possible.
 *
 *   <root>/runs/<runId>/run.json       – the run, rewritten atomically after every action
 *   <root>/runs/<runId>/events.jsonl   – append-only event log
 *   <root>/runs/<runId>/evidence/      – screenshots and other binary evidence
 */
/** What Architect needs from storage. RunStore keeps runs on disk; the Worker uses Supabase. */
export interface RunStoreLike {
  /** Base location (a directory on disk; a label for remote stores). */
  readonly root: string;
  /** Where a run's files live (a directory on disk, or a key prefix elsewhere). */
  runDir(runId: string): string;
  save(run: Run): Promise<void>;
  load(runId: string): Promise<Run>;
  exists(runId: string): Promise<boolean>;
  appendEvent(ev: RunEvent): Promise<void>;
  events(runId: string): Promise<RunEvent[]>;
  list(limit?: number): Promise<Run[]>;
  /** Evidence, handoff notes and other files, by path relative to the run. */
  putFile(runId: string, rel: string, data: Uint8Array | string): Promise<void>;
  getFile(runId: string, rel: string): Promise<Uint8Array>;
}

/** Reject absolute paths and `..` so a run file can never escape its run. */
export function safeRel(rel: string): string {
  const clean = rel.replace(/\\/g, "/");
  if (!clean || clean.startsWith("/") || /^[a-z]:/i.test(clean) || clean.split("/").includes("..")) {
    throw new Error(`invalid run file path ${rel}`);
  }
  return clean;
}

/** If a crash left the last line unfinished, close it so the next event starts on its own line. */
async function endLastLine(file: string): Promise<void> {
  const handle = await open(file, "r").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (!handle) return;
  let torn = false;
  try {
    const { size } = await handle.stat();
    if (size) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      torn = last[0] !== 0x0a;
    }
  } finally {
    await handle.close();
  }
  if (torn) await appendFile(file, "\n");
}

export class RunStore implements RunStoreLike {
  /** inf512-v1 at-rest encryption; undefined (no INF512_MASTER_KEY) keeps the old plaintext files. */
  readonly rest?: AtRest;

  constructor(readonly root: string, rest?: AtRest) {
    this.rest = rest;
  }

  runDir(runId: string) {
    if (!/^run_[a-z0-9]+$/i.test(runId)) throw new NotFoundError(`run ${runId} not found (invalid run id)`);
    return path.join(this.root, "runs", runId);
  }

  private writes = new Map<string, Promise<void>>();

  /** Saves for one run are applied in order, so a slow earlier write never overwrites a later one. */
  save(run: Run): Promise<void> {
    const data = JSON.stringify(run, null, 2);
    const prev = this.writes.get(run.id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => this.write(run.id, data));
    this.writes.set(run.id, next);
    void next.finally(() => {
      if (this.writes.get(run.id) === next) this.writes.delete(run.id);
    }).catch(() => {});
    return next;
  }

  private async write(runId: string, data: string) {
    const dir = this.runDir(runId);
    await mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `run.json.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
    // inf512-v1: sealed when a master key is configured; the tmp name keeps its atomic rename.
    await writeFile(tmp, this.sealBytes("run", runId, new TextEncoder().encode(data)));
    // Windows refuses to replace a file another handle is reading (EPERM/EBUSY/EACCES): retry briefly.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path.join(dir, "run.json"));
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) {
          await rm(tmp, { force: true });
          throw err;
        }
        await new Promise((r) => setTimeout(r, 10 + attempt * 10));
      }
    }
  }

  async load(runId: string): Promise<Run> {
    const raw = new Uint8Array(await readFile(path.join(this.runDir(runId), "run.json")));
    return JSON.parse(new TextDecoder().decode(this.unsealBytes("run", runId, raw))) as Run;
  }

  /** inf512-v1 helpers: pass-through when no master key is configured. */
  private sealBytes(purpose: string, id: string, pt: Uint8Array): Uint8Array {
    return this.rest ? this.rest.seal(purpose, id, pt) : pt;
  }
  private unsealBytes(purpose: string, id: string, blob: Uint8Array): Uint8Array {
    return this.rest ? this.rest.open(purpose, id, blob) : blob;
  }

  async exists(runId: string) {
    return existsSync(path.join(this.runDir(runId), "run.json"));
  }

  /**
   * Appends to one log run in the order they were called: concurrent appendFile calls may land in
   * either order, and the log is the run's history.
   */
  async appendEvent(ev: RunEvent): Promise<void> {
    const dir = this.runDir(ev.runId);
    const file = path.join(dir, "events.jsonl");
    // inf512-v1: each line is one GCM envelope (base64) so appends stay line-oriented.
    const blob = this.sealBytes("events", ev.runId, new TextEncoder().encode(JSON.stringify(ev)));
    const line = Buffer.from(blob).toString("base64");
    return withFileLock(`events:${file}`, async () => {
      await mkdir(dir, { recursive: true });
      try {
        if (!this.tails.has(file)) {
          await endLastLine(file);
          this.tails.add(file);
        }
        await appendFile(file, `${line}\n`);
      } catch (err) {
        this.tails.delete(file); // a failed append may have left a partial line: check again next time
        throw err;
      }
    });
  }

  async events(runId: string): Promise<RunEvent[]> {
    const file = path.join(this.runDir(runId), "events.jsonl");
    if (!existsSync(file)) return [];
    const events: RunEvent[] = [];
    let failure: unknown;
    for (const l of (await readFile(file, "utf8")).split("\n")) {
      if (!l) continue;
      try {
        // inf512-v1 writes one base64 GCM envelope per line; legacy logs wrote raw JSON.
        // A line beginning with "{" cannot be base64, so migration on read is free.
        const raw = l.startsWith("{") ? new TextEncoder().encode(l) : Buffer.from(l, "base64");
        events.push(JSON.parse(new TextDecoder().decode(this.unsealBytes("events", runId, raw))) as RunEvent);
      } catch (err) {
        failure = err;
      }
    }
    // A line cut short by a crash or a full disk must not hide the rest. When nothing at all can
    // be read (wrong or missing key), say so instead of showing an empty log.
    if (failure) {
      if (!events.length) throw failure;
      console.warn(`[architect] skipped unreadable lines in the event log of ${runId}`);
    }
    return events;
  }

  /** Per log file: resolves once it is known to end in a newline. */
  /** Logs whose last line has been checked for a crash-torn end since this store opened. */
  private tails = new Set<string>();

  async list(limit = 50): Promise<Run[]> {
    const dir = path.join(this.root, "runs");
    if (!existsSync(dir)) return [];
    const ids = await readdir(dir);
    const runs = await Promise.all(ids.map((id) => this.load(id).catch(() => undefined)));
    return runs
      .filter((r): r is Run => !!r)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async putFile(runId: string, rel: string, data: Uint8Array | string) {
    const file = path.join(this.runDir(runId), safeRel(rel));
    await mkdir(path.dirname(file), { recursive: true });
    const pt = typeof data === "string" ? new TextEncoder().encode(data) : data;
    // inf512-v1: files >= 16 bytes go out as XTS+HMAC envelopes (bound to run id + path).
    await writeFile(file, this.sealBytes("file", `${runId}/${safeRel(rel)}`, pt));
  }

  async getFile(runId: string, rel: string): Promise<Uint8Array> {
    const raw = new Uint8Array(await readFile(path.join(this.runDir(runId), safeRel(rel))));
    return this.unsealBytes("file", `${runId}/${safeRel(rel)}`, raw);
  }
}
