/** /v1/signals on the hosted Worker: a product's signal starts a run; never for guests. */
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
  summary: "Follow up",
  permissions: ["http.read"],
  startUrl: null,
  steps: [{ title: "Look", instruction: "Look into it", instruments: [], checkpoint: false }],
  successCriteria: ["done"],
};

let dir: string;
let arch: ConductorEngine;
let env: Env;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "conductor-worker-signals-"));
  arch = new ConductorEngine({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
  vi.spyOn(arch, "perform").mockImplementation(async (run) => run);
  env = { CONDUCTOR_API_TOKEN: "machine-token", CONDUCTOR_RATE_LIMIT_PER_MIN: "off" } as unknown as Env;
  const conductor = new Conductor({ storage: { setAlarm: async () => {} } } as never, env);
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

const signal = (product: string, body: unknown, headers: Record<string, string> = { authorization: "Bearer machine-token" }) =>
  worker.fetch(
    new Request(`https://rchtch.app/v1/signals/${product}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    env,
  );

describe("hosted Worker signals", () => {
  it("starts a run from a matching built-in rule", async () => {
    const res = await signal("spectre", { type: "renewal_risk", payload: { account: "Acme" } });
    expect(res.status).toBe(202);
    const out = (await res.json()) as { started: boolean; runId: string };
    expect(out.started).toBe(true);
    const run = await arch.store.load(out.runId);
    expect(run.score.goal).toContain("Acme");
    expect(arch.perform).toHaveBeenCalledTimes(1);
  });

  it("accepts a signal no rule matches without starting anything", async () => {
    const res = await signal("unknown", { type: "x" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ accepted: true, started: false });
    expect(await arch.store.list(10)).toEqual([]);
  });

  it("is closed to guests", async () => {
    const res = await signal("spectre", { type: "renewal_risk" }, { "x-conductor-guest": "0b8f2a52-7c3e-4a1e-9b0a-1f4d6c2e9a11" });
    expect(res.status).toBe(401);
    expect(await arch.store.list(10)).toEqual([]);
  });

  it("uses the rules in CONDUCTOR_TRIGGERS instead of the defaults", async () => {
    env.CONDUCTOR_TRIGGERS = JSON.stringify([{ product: "shop", type: "*", goal: "Restock {{payload.item}}" }]);
    const out = (await (await signal("shop", { type: "low", payload: { item: "paper" } })).json()) as { runId: string };
    expect((await arch.store.load(out.runId)).score.goal).toBe("Restock paper");
    expect(await (await signal("spectre", { type: "renewal_risk" })).json()).toMatchObject({ started: false });
  });

  it("starts nothing when CONDUCTOR_TRIGGERS cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const bad of ["not json", "{}", JSON.stringify([{ product: "spectre", type: "*", goal: "g", permissions: ["root"] }])]) {
      env.CONDUCTOR_TRIGGERS = bad;
      const res = await signal("spectre", { type: "renewal_risk" });
      expect(res.status).toBe(500);
      expect(await res.text()).toContain("CONDUCTOR_TRIGGERS");
    }
    expect(await arch.store.list(10)).toEqual([]);
  });
});
