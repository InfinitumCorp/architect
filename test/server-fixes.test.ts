import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

let dir: string, server: Server, port: number, architect: Architect;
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
  architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, "data") });
  server = createArchitectServer({ architect, token: "t" });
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
    const run = await architect.start("look");
    expect((await call(`/v1/runs/${run.id}/evidence/nope.png`)).status).toBe(404);
  });

  it("does not rerun a plan that is still waiting for review", async () => {
    const run = await architect.start("look", { review: "request_review" });
    expect(architect.awaitingPlanReview(run)).toBe(true);
    expect((await call(`/v1/runs/${run.id}/encore`, { method: "POST", body: "{}" })).status).toBe(409);
    await expect(architect.encore(run.id, {})).rejects.toThrow(/plan review/);
  });

  it("encore answers with the new run's id, and 404 for a run that does not exist", async () => {
    expect((await call(`/v1/runs/run_doesnotexist/encore`, { method: "POST", body: "{}" })).status).toBe(404);
    const run = await architect.start("look");
    await architect.store.save({ ...run, status: "succeeded" });
    const res = await call(`/v1/runs/${run.id}/encore`, { method: "POST", body: "{}" });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    expect(runId).toMatch(/^run_/);
    expect(runId).not.toBe(run.id);
    expect((await architect.store.load(runId)).parentRunId).toBe(run.id);
  });

  it("answers 409, not 202, when a finished run is recovered", async () => {
    const run = await architect.start("look");
    await architect.store.save({ ...run, status: "succeeded" });
    const res = await call(`/v1/runs/${run.id}/recover`, { method: "POST", body: "{}" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/already finished/);
  });

  it("refuses a schedule with an unknown mode or day instead of defaulting it", async () => {
    const post = (extra: Record<string, unknown>) =>
      call("/v1/schedules", { method: "POST", body: JSON.stringify({ name: "nightly", score: "s", everyMinutes: 60, ...extra }) });
    expect((await post({ autonomy: "Rehearsal " })).status).toBe(400);
    expect((await post({ window: { days: [1, 9] } })).status).toBe(400);
  });

  it("cancels only a run that is performing", async () => {
    expect((await call("/v1/runs/run_nosuchrun/cancel", { method: "POST", body: "{}" })).status).toBe(404);
    const run = await architect.start("look");
    const res = await call(`/v1/runs/${run.id}/cancel`, { method: "POST", body: "{}" });
    expect(res.status).toBe(409);
    expect(architect.cancel(run.id)).toBe(false);
  });

  it("answers 404, not 500, for a malformed run id", async () => {
    expect((await call("/v1/runs/abc")).status).toBe(404);
    expect((await call("/v1/runs/abc/events")).status).toBe(404);
  });

  it("refuses an oversized relay body instead of truncating it", async () => {
    const res = await call("/hrvst-usage/events", { method: "POST", body: JSON.stringify({ pad: "x".repeat(300_000) }) });
    expect(res.status).toBe(413);
    expect((await call("/v1/search", { method: "POST", body: JSON.stringify({ q: "x".repeat(100_000) }) })).status).toBe(413);
  });

  it("keeps every comment when several arrive at once", async () => {
    const run = await architect.start("look");
    await Promise.all(["one", "two", "three", "four"].map((t) => architect.comment(run.id, "score", t)));
    expect((await architect.store.load(run.id)).comments?.map((c) => c.text).sort()).toEqual(["four", "one", "three", "two"]);
  });
});
