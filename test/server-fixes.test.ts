import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Conductor } from "../src/conductor.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createConductorServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

let dir: string, server: Server, port: number, conductor: Conductor;
const call = (p: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${port}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "server-fixes-"));
  const ws = new WorkspaceInstrument(path.join(dir, "ws"));
  await mkdir(ws.root, { recursive: true });
  const brain = new ScriptedBrain(
    {
      summary: "s",
      permissions: ["workspace.read"],
      startUrl: null,
      steps: [{ title: "Look", instruction: "look", instruments: ["workspace"], checkpoint: false }],
      successCriteria: ["done"],
    },
    [],
  );
  conductor = new Conductor({ brain, instruments: [ws], dataDir: path.join(dir, "data") });
  server = createConductorServer({ conductor, token: "t" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("server", () => {
  it("answers 400 to a path that is not a URL, and keeps serving", async () => {
    // fetch would normalise the path, so send it as it is.
    const status = await new Promise<number>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path: "//" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
        .on("error", reject)
        .end();
    });
    expect(status).toBe(400);
    expect((await call("/healthz")).status).toBe(200);
  });

  it("answers 404 for evidence that does not exist", async () => {
    const run = await conductor.start("look");
    expect((await call(`/v1/runs/${run.id}/evidence/nope.png`)).status).toBe(404);
  });

  it("does not rerun a plan that is still waiting for review", async () => {
    const run = await conductor.start("look", { review: "request_review" });
    expect(conductor.awaitingPlanReview(run)).toBe(true);
    expect((await call(`/v1/runs/${run.id}/encore`, { method: "POST", body: "{}" })).status).toBe(409);
    await expect(conductor.encore(run.id, {})).rejects.toThrow(/plan review/);
  });

  it("keeps every comment when several arrive at once", async () => {
    const run = await conductor.start("look");
    await Promise.all(["one", "two", "three", "four"].map((t) => conductor.comment(run.id, "score", t)));
    expect((await conductor.store.load(run.id)).comments?.map((c) => c.text).sort()).toEqual(["four", "one", "three", "two"]);
  });
});
