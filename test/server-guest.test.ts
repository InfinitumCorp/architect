/** `architect serve` with Cumulus ID owners: a signed-out guest is confined to their own work. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Architect } from "../src/architect.js";
import type { ScoreDraft } from "../src/brain.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { ScriptedBrain } from "./helpers.js";

const ALICE = "alice-0123456789abcdef";
const BOB = "bob-0123456789abcdef00";
const draft: ScoreDraft = {
  summary: "Look something up",
  permissions: ["browser", "http.read", "workspace.read", "workspace.write", "shell"],
  startUrl: null,
  steps: [{ title: "Look", instruction: "look", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["found"],
};

let dir: string, server: Server, port: number, architect: Architect;
let goals: string[];

beforeAll(async () => {
  delete process.env.ARCHITECT_REQUIRE_SIGNIN;
  dir = await mkdtemp(path.join(tmpdir(), "server-guest-"));
  const ws = new WorkspaceInstrument(path.join(dir, "ws"));
  await mkdir(ws.root, { recursive: true });
  await writeFile(path.join(ws.root, "private.txt"), "OWNER-PRIVATE-FILE");
  const brain = new ScriptedBrain(draft, []);
  goals = [];
  const compose = brain.compose.bind(brain);
  brain.compose = async (...args: unknown[]) => {
    goals.push(String(args[0]));
    return compose();
  };
  architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, "data") });
  server = createArchitectServer({ architect, workspace: ws.root, cidOwners: ["owner"], cidVerify: async () => null });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const call = (p: string, guest: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}${p}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(guest ? { "x-architect-guest": guest } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const start = async (guest: string, goal: string) => {
  const res = await call("/v1/runs", guest, { goal, composeOnly: true });
  expect(res.status).toBe(202);
  return (await res.json()) as { id: string; owner?: string; score: { permissions: string[] } };
};
const ids = async (guest: string) => ((await (await call("/v1/runs", guest)).json()) as Array<{ id: string }>).map((r) => r.id);

describe("architect serve: guest isolation", () => {
  it("gives a guest's run no files, shell, browser or mentions", async () => {
    const run = await start(ALICE, "read @private.txt");
    expect(run.owner).toBe(`guest:${ALICE}`);
    expect(run.score.permissions).toEqual(["http.read"]);
    expect(goals.at(-1)).not.toContain("OWNER-PRIVATE-FILE");
  });

  it("refuses every route that is not scoped to the guest", async () => {
    for (const p of ["files", "code/tree", "code/file?path=private.txt", "schedules", "scores", "settings", "routines", "receipts", "detect", "openclaw"]) {
      expect((await call(`/v1/${p}`, ALICE)).status, p).toBe(401);
    }
    for (const p of ["shell", "signals/shop", "scores/import"]) {
      expect((await call(`/v1/${p}`, ALICE, { command: "true" })).status, p).toBe(401);
    }
    expect(await (await call("/v1/models", ALICE)).json()).toMatchObject({ files: false, shell: false, code: false });
  });

  it("shows, continues and approves only the guest's own runs", async () => {
    const operators = await architect.start("operator work");
    const bobs = await start(BOB, "bob work");
    const alices = await start(ALICE, "alice work");
    expect(await ids(ALICE)).toContain(alices.id);
    expect(await ids(ALICE)).not.toContain(bobs.id);
    expect(await ids("")).toEqual([]);
    for (const other of [operators.id, bobs.id]) {
      expect((await call(`/v1/runs/${other}`, ALICE)).status).toBe(404);
      expect((await call(`/v1/runs/${other}/events`, ALICE)).status).toBe(404);
      expect((await call(`/v1/runs/${other}/cancel`, ALICE, {})).status).toBe(404);
      expect((await call("/v1/runs", ALICE, { goal: "more", followUp: other, composeOnly: true })).status).toBe(404);
    }
    const decide = vi.spyOn(architect, "decide").mockReturnValue(true);
    const pending = vi.spyOn(architect, "pendingApprovals", "get").mockReturnValue([
      { id: "apr_1", runId: operators.id, stepId: "s1", kind: "action", reason: "irreversible", createdAt: new Date().toISOString() },
    ]);
    expect(await (await call("/v1/approvals", ALICE)).json()).toEqual([]);
    expect((await call("/v1/approvals/apr_1", ALICE, { approved: true })).status).toBe(404);
    expect(decide).not.toHaveBeenCalled();
    decide.mockRestore();
    pending.mockRestore();
  });

  it("records a guest as \"guest\" whatever \"by\" the client sends", async () => {
    const run = await start(ALICE, "alice notes");
    const res = await call(`/v1/runs/${run.id}/comments`, ALICE, { target: "score", text: "note", by: "william" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ by: "guest" });
  });

  it("keeps the guest id in a cookie for reads that cannot send headers", async () => {
    const res = await call("/v1/runs", ALICE, { goal: "alice again", composeOnly: true });
    const run = (await res.json()) as { id: string };
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict/);
    const sent = { cookie: cookie.split(";")[0]! };
    expect((await call(`/v1/runs/${run.id}`, "", undefined, sent)).status).toBe(200);
    expect((await call(`/v1/runs/${run.id}/comments`, "", { text: "x" }, sent)).status).toBe(404);
  });
});

describe("architect serve restarted with guests turned off", () => {
  it("still gives a guest's stored run no browser", async () => {
    const restarted = new Architect({ brain: new ScriptedBrain(draft, []), instruments: [], dataDir: path.join(dir, "data") });
    createArchitectServer({ architect: restarted, token: "machine-token" });
    const run = await restarted.start("left over from a guest", { owner: `guest:${ALICE}` });
    expect(run.score.permissions).not.toContain("browser");
    expect((await restarted.start("operator work")).score.permissions).toContain("browser");
  });
});
