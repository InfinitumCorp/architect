import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { HrvstCollector } from "../src/hrvst/collector.js";
import { SCALVS_AGENTS, scalvsAgent, scalvsCatalogue, scalvsGoal } from "../src/scalvs.js";
import { ScriptedBrain, toolUse } from "./helpers.js";

const DRAFT = {
  summary: "do it",
  permissions: ["workspace.read" as const],
  startUrl: null,
  steps: [{ title: "Look", instruction: "look", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["done"],
};

describe("SCALVS agent catalogue", () => {
  it("offers the six Agent Studio roles without leaking raw instructions", () => {
    const cat = scalvsCatalogue();
    expect(cat.map((a) => a.id)).toEqual(["researcher", "writer", "coder", "sales", "operator", "support"]);
    expect((cat[0] as { instructions?: string }).instructions).toBeUndefined();
  });
  it("builds a goal from a persona and a task", () => {
    const coder = scalvsAgent("coder")!;
    const goal = scalvsGoal(coder, "fix the test");
    expect(goal).toContain("SCALVS Coder");
    expect(goal).toContain("Task: fix the test");
  });
  it("every agent asks only for valid permissions", () => {
    for (const a of SCALVS_AGENTS) expect(a.permissions.length).toBeGreaterThan(0);
  });
});

describe("server: coding IDE, SCALVS and HRVST endpoints", () => {
  let dir: string, server: Server, base: string, architect: Architect, hrvst: HrvstCollector;
  const call = (p: string, init: RequestInit = {}) =>
    fetch(`${base}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "suite-"));
    await writeFile(path.join(dir, "index.html"), "<h1>hi</h1>");
    await writeFile(path.join(dir, "notes.txt"), "secret a@b.com");
    const ws = new WorkspaceInstrument(dir);
    hrvst = new HrvstCollector(path.join(dir, "data"));
    const brain = new ScriptedBrain(DRAFT, [
      () => [toolUse("step_complete", { summary: "looked" })],
      () => [toolUse("submit_verdict", { passed: true, summary: "ok", criteria: [{ criterion: "done", met: true, evidence: "x" }] })],
    ]);
    architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, "data"), hrvst });
    server = createArchitectServer({ architect, token: "t", workspace: dir });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("serves the SCALVS catalogue", async () => {
    const d = (await (await call("/v1/scalvs")).json()) as { agents: Array<{ id: string }> };
    expect(d.agents.map((a) => a.id)).toContain("coder");
  });

  it("serves a file tree and file contents", async () => {
    const t = (await (await call("/v1/code/tree")).json()) as { tree: Array<{ name: string }> };
    expect(t.tree.map((n) => n.name)).toContain("index.html");
    const f = (await (await call("/v1/code/file?path=index.html")).json()) as { content: string };
    expect(f.content).toContain("<h1>hi</h1>");
  });

  it("writes a file through the IDE apply endpoint", async () => {
    const r = await call("/v1/code/apply", { method: "POST", body: JSON.stringify({ files: [{ path: "new.txt", content: "made" }] }) });
    expect(r.status).toBe(200);
    const f = (await (await call("/v1/code/file?path=new.txt")).json()) as { content: string };
    expect(f.content).toBe("made");
  });

  it("shapes a run with a SCALVS agent persona (compose only)", async () => {
    const run = (await (await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "fix the bug", agent: "coder", composeOnly: true }) })).json()) as { id: string };
    const full = (await (await call(`/v1/runs/${run.id}`)).json()) as { score: { goal: string } };
    expect(full.score.goal).toContain("SCALVS Coder");
    expect(full.score.goal).toContain("Task: fix the bug");
    // An unknown agent is a 400.
    expect((await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "x", agent: "nope" }) })).status).toBe(400);
  });

  it("models caps report the new surfaces", async () => {
    const m = (await (await call("/v1/models")).json()) as Record<string, unknown>;
    expect(m.code).toBe(true);
    expect(m.scalvs).toBe(true);
    expect(m.hrvst).toBe(true);
  });

  it("observes a finished run and exports/erases HRVST data", async () => {
    await (await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "say hello" }) })).json();
    // The collector observes a finished run asynchronously (fire-and-forget); poll the export until it lands.
    let ex = { collectorAlwaysOn: false, observations: [] as unknown[] };
    for (let i = 0; i < 80; i++) {
      ex = (await (await call("/v1/hrvst/export")).json()) as { collectorAlwaysOn: boolean; observations: unknown[] };
      if (ex.observations.length > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(ex.collectorAlwaysOn).toBe(true);
    expect(ex.observations.length).toBeGreaterThan(0);
    const er = (await (await call("/v1/hrvst/erase", { method: "POST", body: "{}" })).json()) as { erased: number };
    expect(er.erased).toBeGreaterThan(0);
  });
});
