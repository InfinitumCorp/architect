/** `architect serve`: a run played from a Score or started by a signal belongs to the signed-in person. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Architect } from "../src/architect.js";
import type { ScoreDraft } from "../src/brain.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

const draft: ScoreDraft = {
  summary: "Look something up",
  permissions: ["http.read"],
  startUrl: null,
  steps: [{ title: "Look", instruction: "look", instruments: [], checkpoint: false }],
  successCriteria: ["found"],
};

let dir: string;
let server: ReturnType<typeof createArchitectServer>;
let base: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "server-score-owner-"));
  const architect = new Architect({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
  vi.spyOn(architect, "perform").mockImplementation(async (run) => run);
  server = createArchitectServer({ architect, cidOwners: ["owner"], cidVerify: async (t) => (t === "owner-token" ? { cid: "owner" } : null) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}${p}`, { method: "POST", headers: { authorization: "Bearer owner-token", "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as { id: string; owner?: string } };
};

describe("architect serve: Score playback", () => {
  it("records the signed-in person as the owner of the played run", async () => {
    const run = await post("/v1/runs", { goal: "look", composeOnly: true });
    expect(run.body.owner).toBe("owner");
    expect((await post("/v1/scores", { runId: run.body.id, name: "look" })).status).toBe(201);
    const played = await post("/v1/scores/look/play", {});
    expect(played.status).toBe(202);
    expect(played.body.owner).toBe("owner");
  });
});

describe("architect serve: signals", () => {
  it("records the signed-in person as the owner of the run a signal starts", async () => {
    const out = (await post("/v1/signals/spectre", { type: "renewal_risk", payload: { account: "Acme" } })).body as unknown as { runId: string };
    const run = (await (await fetch(`${base}/v1/runs/${out.runId}`, { headers: { authorization: "Bearer owner-token" } })).json()) as { owner?: string };
    expect(run.owner).toBe("owner");
  });
});

describe("architect serve: schedules", () => {
  const list = async () => (await (await fetch(`${base}/v1/schedules`, { headers: { authorization: "Bearer owner-token" } })).json()) as { name: string; owner?: string }[];

  it("records the signed-in person as the owner and erases the schedule with their account", async () => {
    const run = await post("/v1/runs", { goal: "look", composeOnly: true });
    await post("/v1/scores", { runId: run.body.id, name: "scheduled-look" });
    const schedule = { name: "daily-look", score: "scheduled-look", dailyAt: "09:00", owner: "someone-else" };
    expect((await post("/v1/schedules", { ...schedule, window: { days: ["mon"] } })).status).toBe(400);
    expect((await post("/v1/schedules", schedule)).status).toBe(201);
    expect(await list()).toMatchObject([{ name: "daily-look", owner: "owner" }]);
    expect((await post("/v1/account/delete", { confirm: "DELETE" })).status).toBe(200);
    expect(await list()).toEqual([]);
  });
});
