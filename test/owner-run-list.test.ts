import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunStore, type RunStoreLike } from "../src/store.js";
import { DurableRunStore, type KvStorage } from "../src/stores/durable.js";
import { SupabaseRunStore } from "../src/stores/supabase.js";
import type { Run } from "../src/types.js";

// A person's run list is their own newest runs, however many runs other people started since.

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "owner-list-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const run = (n: number, owner: string) =>
  ({ id: `run_${n}`, owner, createdAt: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(), score: {} }) as unknown as Run;

const memory = (): KvStorage => {
  const map = new Map<string, unknown>();
  return {
    get: async <T>(k: string) => map.get(k) as T | undefined,
    put: async (k: string, v: unknown) => void map.set(k, v),
    list: async <T>({ prefix }: { prefix: string }) => new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
};

/** Two old runs of one guest behind 501 newer runs of another. */
const runs = [run(1, "guest:me"), run(2, "guest:me"), ...Array.from({ length: 501 }, (_, i) => run(i + 3, "guest:other"))];

describe("listing one owner's runs", () => {
  it.each<[string, () => RunStoreLike]>([
    ["files", () => new RunStore(dir)],
    ["Durable Object", () => new DurableRunStore(memory())],
  ])("finds them behind other people's newer runs (%s)", async (_name, make) => {
    const store = make();
    for (const r of runs) await store.save(r);
    expect((await store.list(50, "guest:me")).map((r) => r.id)).toEqual(["run_2", "run_1"]);
    expect((await store.list(1, "guest:me")).map((r) => r.id)).toEqual(["run_2"]);
    expect(await store.list(50, "guest:nobody")).toEqual([]);
    expect((await store.list(2)).map((r) => r.id)).toEqual(["run_503", "run_502"]);
  }, 30_000);

  it("asks the database for that owner's runs", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const store = new SupabaseRunStore({ call: async (fn, args) => (calls.push([fn, args]), [run(1, "guest:me")]) });
    expect(await store.list(5, "guest:me")).toHaveLength(1);
    expect(calls).toEqual([["architect_list_owner_runs", { p_owner: "guest:me", p_limit: 5 }]]);
  });

  it.each([
    'function public.architect_list_owner_runs(p_owner => text, p_limit => integer) does not exist',
    'Supabase architect_list_owner_runs: HTTP 404 {"code":"PGRST202"}',
  ])("filters the newest runs until the database has that function", async (message) => {
    const store = new SupabaseRunStore({
      call: async (fn) => {
        if (fn === "architect_list_owner_runs") throw new Error(message);
        return [run(3, "guest:other"), run(2, "guest:me"), run(1, "guest:me")];
      },
    });
    expect((await store.list(1, "guest:me")).map((r) => r.id)).toEqual(["run_2"]);
  });

  it("does not hide other database errors", async () => {
    const store = new SupabaseRunStore({ call: async () => { throw new Error("connection refused"); } });
    await expect(store.list(5, "guest:me")).rejects.toThrow("connection refused");
  });
});
