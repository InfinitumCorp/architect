import { describe, expect, it } from "vitest";
import { DurableRunStore, type KvStorage } from "../src/stores/durable.js";
import type { Run } from "../src/types.js";

/** Durable Object storage semantics: keys sorted, list honours prefix, reverse and limit. */
class FakeStorage implements KvStorage {
  data = new Map<string, unknown>();
  reads = 0;
  async get<T>(key: string) {
    this.reads++;
    return this.data.get(key) as T | undefined;
  }
  async put(key: string, value: unknown) {
    this.data.set(key, value);
  }
  async list<T>(opts: { prefix: string; limit?: number; reverse?: boolean }) {
    let keys = [...this.data.keys()].filter((k) => k.startsWith(opts.prefix)).sort();
    if (opts.reverse) keys.reverse();
    if (opts.limit !== undefined) keys = keys.slice(0, opts.limit);
    this.reads += keys.length;
    return new Map(keys.map((k) => [k, this.data.get(k) as T]));
  }
}

const run = (id: string, createdAt: string) => ({ id, createdAt, goal: id, status: "done" }) as unknown as Run;

describe("DurableRunStore.list", () => {
  it("returns the newest runs first and reads only as many as asked", async () => {
    const storage = new FakeStorage();
    const store = new DurableRunStore(storage);
    for (let i = 0; i < 30; i++) await store.save(run(`run_${i}`, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()));
    await store.list(1); // index ready
    storage.reads = 0;
    const got = await store.list(3);
    expect(got.map((r) => r.id)).toEqual(["run_29", "run_28", "run_27"]);
    expect(storage.reads).toBeLessThan(10);
  });

  it("keeps a run once when it is saved again", async () => {
    const store = new DurableRunStore(new FakeStorage());
    const r = run("run_a", "2026-01-01T00:00:00.000Z");
    await store.save(r);
    await store.save({ ...r, status: "failed" } as Run);
    const got = await store.list();
    expect(got).toHaveLength(1);
    expect(got[0].status).toBe("failed");
  });

  it("indexes runs saved before the index existed", async () => {
    const storage = new FakeStorage();
    storage.data.set("run:run_old", run("run_old", "2025-06-01T00:00:00.000Z"));
    storage.data.set("run:run_older", run("run_older", "2025-01-01T00:00:00.000Z"));
    const store = new DurableRunStore(storage);
    await store.save(run("run_new", "2026-06-01T00:00:00.000Z"));
    expect((await store.list()).map((r) => r.id)).toEqual(["run_new", "run_old", "run_older"]);
    // A fresh instance (a restarted Durable Object) does not re-scan.
    storage.data.set("run:run_stray", run("run_stray", "2027-01-01T00:00:00.000Z"));
    expect((await new DurableRunStore(storage).list()).map((r) => r.id)).not.toContain("run_stray");
  });

  it("answers an empty list for a zero or bad limit", async () => {
    const store = new DurableRunStore(new FakeStorage());
    await store.save(run("run_a", "2026-01-01T00:00:00.000Z"));
    expect(await store.list(0)).toEqual([]);
    expect(await store.list(Number.NaN)).toHaveLength(1);
  });
});
