/** Autopilot schedules on the hosted Worker: kept in Durable Object storage and started by its alarm; closed to guests. */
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
let alarms: number[];
let conductor: ConductorEngine;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "conductor-worker-schedules-"));
  arch = new ConductorEngine({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
  vi.spyOn(arch, "perform").mockImplementation(async (run) => run);
  env = { CONDUCTOR_API_TOKEN: "machine-token", CONDUCTOR_RATE_LIMIT_PER_MIN: "off" } as unknown as Env;
  stored = new Map();
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: unknown) => void stored.set(key, value),
    delete: async (key: string) => stored.delete(key),
    list: async ({ prefix }: { prefix: string }) => new Map([...stored].filter(([k]) => k.startsWith(prefix))),
    setAlarm: async (at: number) => void alarms.push(at - Date.now()),
  };
  alarms = [];
  conductor = new Conductor({ storage } as never, env);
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

const saveScore = async (name: string) => {
  const run = (await (await call("POST", "/v1/runs", { goal: "look", composeOnly: true })).json()) as { id: string };
  expect((await call("POST", "/v1/scores", { runId: run.id, name })).status).toBe(201);
};
const hourly = { name: "hourly-look", score: "look", everyMinutes: 60, inputs: { topic: "tides" } };
const fired = () => vi.mocked(arch.perform).mock.calls.map(([run]) => run);

describe("hosted Worker: Autopilot schedules", () => {
  it("saves a schedule, arms the alarm, lists and removes it", async () => {
    await saveScore("look");
    const res = await call("POST", "/v1/schedules", hourly);
    expect(res.status).toBe(201);
    expect(alarms.at(-1)).toBeLessThanOrEqual(1_000);
    expect(await (await call("GET", "/v1/schedules")).json()).toMatchObject([{ name: "hourly-look", enabled: true, autonomy: "autopilot" }]);
    expect((await call("DELETE", "/v1/schedules/hourly-look")).status).toBe(200);
    expect(await (await call("GET", "/v1/schedules")).json()).toEqual([]);
  });

  it("starts a due schedule from the alarm, once per interval, and keeps the alarm going", async () => {
    await saveScore("look");
    await call("POST", "/v1/schedules", hourly);
    alarms.length = 0;
    await conductor.alarm();
    expect(fired()).toHaveLength(1);
    const run = await arch.store.load(fired()[0]!.id);
    expect(run.source).toBe("schedule:hourly-look");
    expect(run.score.inputs).toMatchObject({ topic: "tides" });
    expect(alarms.length).toBeGreaterThan(0);
    await conductor.alarm();
    expect(fired()).toHaveLength(1);
    expect(alarms.at(-1)).toBeGreaterThan(30_000);
    expect(await (await call("GET", "/v1/schedules")).json()).toMatchObject([{ lastRunId: run.id }]);
  });

  it("starts nothing and stops waking when no schedule is enabled", async () => {
    await saveScore("look");
    await call("POST", "/v1/schedules", { ...hourly, enabled: false });
    alarms.length = 0;
    await conductor.alarm();
    expect(fired()).toEqual([]);
    expect(alarms).toEqual([]);
  });

  it("refuses a schedule for a missing Score or with office hours it cannot read", async () => {
    expect((await call("POST", "/v1/schedules", hourly)).status).toBe(404);
    await saveScore("look");
    for (const window of [{ days: ["mon"] }, { days: "mon" }, { days: [1, 9] }, "weekdays", { from: 9, to: 17 }]) {
      expect((await call("POST", "/v1/schedules", { ...hourly, window })).status).toBe(400);
    }
    expect(await (await call("GET", "/v1/schedules")).json()).toEqual([]);
  });

  it("is closed to guests", async () => {
    const guest = { "x-conductor-guest": "0b8f2a52-7c3e-4a1e-9b0a-1f4d6c2e9a11" };
    expect((await call("GET", "/v1/schedules", undefined, guest)).status).toBe(401);
    expect((await call("POST", "/v1/schedules", hourly, guest)).status).toBe(401);
    expect((await call("DELETE", "/v1/schedules/hourly-look", undefined, guest)).status).toBe(401);
  });

  it("owns a signed-in person's scheduled runs by their cid and erases the schedule with their account", async () => {
    await saveScore("look");
    // The Worker sets this header from the verified token and drops any the client sent.
    const asAnn = (method: string, pathname: string, body: unknown) =>
      conductor.fetch(new Request(`https://rchtch.app${pathname}`, { method, headers: { "x-conductor-caller-cid": "cid_ann" }, body: JSON.stringify(body) }));
    expect((await asAnn("POST", "/v1/schedules", { ...hourly, owner: "cid_ben" })).status).toBe(201);
    await call("POST", "/v1/schedules", { ...hourly, name: "operators-look" });
    await conductor.alarm();
    expect(fired().map((r) => r.owner)).toEqual(["cid_ann", undefined]);
    expect((await asAnn("POST", "/v1/account/delete", { confirm: "DELETE" })).status).toBe(200);
    expect(((await (await call("GET", "/v1/schedules")).json()) as { name: string }[]).map((s) => s.name)).toEqual(["operators-look"]);
  });
});
