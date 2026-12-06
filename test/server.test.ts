import { mkdtemp, rm, mkdir } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { ArchitectClient, ArchitectError } from "../src/sdk.js";
import { ScriptedBrain, toolUse } from "./helpers.js";

let dir: string;
let server: Server;
let client: ArchitectClient;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "architect-server-"));
  const ws = new WorkspaceInstrument(path.join(dir, "ws"));
  await mkdir(ws.root, { recursive: true });
  const brain = new ScriptedBrain(
    {
      summary: "Write a release note",
      permissions: ["workspace.write", "workspace.read", "shell"],
      startUrl: null,
      steps: [{ title: "Publish note", instruction: "publish", instruments: ["workspace"], checkpoint: false }],
      successCriteria: ["note exists"],
    },
    [
      // Classified irreversible ("git push"), so it waits for an API approval; harmless when it runs.
      () => [toolUse("workspace_run", { command: 'node -e "process.exit(0)" -- git push' })],
      () => [toolUse("step_complete", { summary: "published" })],
      () => [toolUse("submit_verdict", { passed: true, summary: "ok", criteria: [{ criterion: "note exists", met: true, evidence: "x" }] })],
    ],
  );
  const architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, "data"), approvalTimeoutMs: 20_000 });
  server = createArchitectServer({ architect, token: "secret" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  client = new ArchitectClient({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: "secret" });
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("HTTP API + SDK", () => {
  it("rejects requests without the token", async () => {
    const anon = new ArchitectClient({ baseUrl: (client as unknown as { baseUrl: string }).baseUrl });
    await expect(anon.listRuns()).rejects.toBeInstanceOf(ArchitectError);
  });

  it("runs a Score, surfaces the approval, and finishes after it is approved", async () => {
    const run = await client.run({ goal: "Publish the release note", autonomy: "accompaniment" });
    expect(run.score.steps).toHaveLength(1);

    let approvals = await client.approvals();
    for (let i = 0; i < 50 && approvals.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      approvals = await client.approvals();
    }
    expect(approvals[0]?.tool).toBe("workspace_run");
    await client.decide(approvals[0]!.id, true, undefined, "test");

    const types: string[] = [];
    for await (const ev of client.events(run.id)) types.push(ev.type);
    expect(types).toContain("approval.decided");

    const done = await client.waitForRun(run.id, { intervalMs: 100, timeoutMs: 10_000 });
    expect(done.status).toBe("succeeded");
    expect(done.actions[0]?.approval?.approved).toBe(true);
  }, 30_000);

  it("accepts signals with no matching rule without starting a run", async () => {
    const res = await client.signal("spectre", "nothing_matches", { a: 1 });
    expect(res).toMatchObject({ accepted: true, started: false });
  });
});

it("adds Labyrinth transport with CID bearer independently of the existing Architect API token", async () => {
  const { createServer } = await import("node:http");
  const central = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer cid-session") { res.writeHead(401); res.end("{}"); return; }
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    expect(JSON.parse(Buffer.concat(chunks).toString()).product).toBe("architect");
    res.writeHead(200, { "content-type": "application/json" }); res.end("[]");
  });
  await new Promise<void>(resolve => central.listen(0, "127.0.0.1", resolve));
  const previous = process.env.LBRNTH_ENDPOINT;
  process.env.LBRNTH_ENDPOINT = `http://127.0.0.1:${(central.address() as { port: number }).port}/api/labyrinth`;
  try {
    const url = (client as unknown as { baseUrl: string }).baseUrl + "/api/labyrinth";
    const send = (token?: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-labyrinth": "1", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ action: "list", product: "spoof" }) });
    expect((await send()).status).toBe(401);
    expect((await send("secret")).status).toBe(401); // legacy product token is not a CID identity
    expect((await send("cid-session")).status).toBe(200);
  } finally {
    if (previous === undefined) delete process.env.LBRNTH_ENDPOINT; else process.env.LBRNTH_ENDPOINT = previous;
    await new Promise<void>(resolve => central.close(() => resolve()));
  }
});

describe("path and id handling", () => {
  const base = () => (client as unknown as { baseUrl: string }).baseUrl;
  const get = (p: string) => fetch(base() + p, { headers: { authorization: "Bearer secret" } });

  it("answers 400, not 500, for a malformed run id", async () => {
    expect((await get("/v1/runs/not-a-run")).status).toBe(400);
    expect((await get("/v1/runs/..%2F..%2Fetc")).status).toBe(400);
  });

  it("rejects evidence names that are not plain png files", async () => {
    expect((await get("/v1/runs/run_abc/evidence/..%2Frun.json")).status).toBe(400);
    expect((await get("/v1/runs/run_abc/evidence/x.txt")).status).toBe(400);
  });

  it("answers 404, not a silent 202, for recover/cancel/encore of an unknown run", async () => {
    for (const action of ["recover", "cancel", "encore"]) {
      const r = await fetch(`${base()}/v1/runs/run_nope/${action}`, {
        method: "POST",
        headers: { authorization: "Bearer secret", "content-type": "application/json" },
        body: "{}",
      });
      expect(r.status, action).toBe(404);
    }
  });
});
