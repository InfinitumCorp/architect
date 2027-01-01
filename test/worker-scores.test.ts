/** Saved Scores on the hosted Worker: kept in Durable Object storage, closed to guests. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conductor as ConductorEngine } from "../src/conductor.js";
import type { ScoreDraft } from "../src/brain.js";
import worker, { Conductor, type Env } from "../src/worker.js";
import { ScriptedBrain } from "./helpers.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("@cloudflare/playwright", () => ({ launch: vi.fn() }));

const draft: ScoreDraft = {
  summary: "Look something up",
  permissions: ["http.read"],
  startUrl: null,
  steps: [{ title: "Look", instruction: "Look up {{topic}}", instruments: [], checkpoint: false }],
  successCriteria: ["found"],
};

let dir: string;
let arch: ConductorEngine;
let env: Env;
let stored: Map<string, unknown>;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "conductor-worker-scores-"));
  arch = new ConductorEngine({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
  vi.spyOn(arch, "perform").mockImplementation(async (run) => run);
  env = { CONDUCTOR_API_TOKEN: "machine-token", CONDUCTOR_RATE_LIMIT_PER_MIN: "off" } as unknown as Env;
  stored = new Map();
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: unknown) => void stored.set(key, value),
    delete: async (key: string) => stored.delete(key),
    list: async ({ prefix }: { prefix: string }) => new Map([...stored].filter(([k]) => k.startsWith(prefix))),
    setAlarm: async () => {},
  };
  const conductor = new Conductor({ storage } as never, env);
  (conductor as unknown as { conductor: ConductorEngine }).conductor = arch;
  env.CONDUCTOR = { idFromName: () => "main", get: () => conductor } as unknown as Env["CONDUCTOR"];
  // Workers-only comparison used by the machine token check.
  Object.assign(crypto.subtle, {
    timingSafeEqual: (a: ArrayBuffer, b: ArrayBuffer) => Buffer.from(a).equals(Buffer.from(b)),
  });
});
afterEach(async () => {
  delete (crypto.subtle as { timingSafeEqual?: unknown }).timingSafeEqual;
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = (method: string, pathname: string, body?: unknown, headers: Record<string, string> = { authorization: "Bearer machine-token" }) =>
  worker.fetch(new Request(`https://rchtch.app${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);

const saveOne = async (name: string) => {
  const run = (await (await call("POST", "/v1/runs", { goal: "look", composeOnly: true })).json()) as { id: string };
  return call("POST", "/v1/scores", { runId: run.id, name });
};

describe("hosted Worker: saved Scores", () => {
  it("saves a run's plan, lists it, plays it with new inputs and deletes it", async () => {
    expect((await saveOne("weekly-look")).status).toBe(201);
    const list = (await (await call("GET", "/v1/scores")).json()) as Array<{ name: string; inputs: string[] }>;
    expect(list.map((s) => [s.name, s.inputs])).toEqual([["weekly-look", ["topic"]]]);

    const played = await call("POST", "/v1/scores/weekly-look/play", { inputs: { topic: "tides" } });
    expect(played.status).toBe(202);
    const run = (await played.json()) as { id: string; score: { inputs: Record<string, string> } };
    expect(run.score.inputs.topic).toBe("tides");
    expect(arch.perform).toHaveBeenCalledWith(expect.objectContaining({ id: run.id }));

    expect((await call("DELETE", "/v1/scores/weekly-look")).status).toBe(200);
    expect((await call("GET", "/v1/scores/weekly-look")).status).toBe(404);
  });

  it("imports an exported package and refuses one that was altered", async () => {
    const saved = (await (await saveOne("original")).json()) as { score: { goal: string }; digest: string };
    expect((await call("POST", "/v1/scores/import", { ...saved, name: "copy" })).status).toBe(201);
    const altered = { ...saved, name: "bad", score: { ...saved.score, goal: "something else" } };
    expect((await call("POST", "/v1/scores/import", altered)).status).toBe(400);
    expect([...stored.keys()].filter((k) => k.startsWith("score:")).sort()).toEqual(["score:copy", "score:original"]);
  });

  it("answers bad requests with 400 or 404 and stores nothing", async () => {
    expect((await saveOne("Not A Name")).status).toBe(400);
    expect((await call("POST", "/v1/scores", { name: "no-run" })).status).toBe(400);
    expect((await call("POST", "/v1/scores/missing/play", {})).status).toBe(404);
    const huge = { name: "huge", description: "x", score: { id: "s", goal: "g", summary: "s", inputs: { a: "x".repeat(1_100_000) }, permissions: [], steps: [{ id: "1", title: "t", instruction: "i", instruments: [], checkpoint: false }], successCriteria: ["c"], createdAt: "2026-01-01" } };
    expect((await call("POST", "/v1/scores/import", huge)).status).toBe(400);
    expect([...stored.keys()].filter((k) => k.startsWith("score:"))).toEqual([]);
  });

  it("is closed to guests", async () => {
    await saveOne("private");
    const guest = { "x-conductor-guest": "alice-0123456789abcdef" };
    for (const [method, pathname] of [["GET", "/v1/scores"], ["GET", "/v1/scores/private"], ["POST", "/v1/scores/private/play"], ["DELETE", "/v1/scores/private"]] as const) {
      expect((await call(method, pathname, method === "POST" ? {} : undefined, guest)).status, `${method} ${pathname}`).toBe(401);
    }
    expect(stored.has("score:private")).toBe(true);
  });
});
