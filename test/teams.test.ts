import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import type { Brain, TurnRequest, TurnResult } from "../src/brain.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { toolUse } from "./helpers.js";

const DRAFT = {
  summary: "do it",
  permissions: ["workspace.read" as const],
  startUrl: null,
  steps: [{ title: "Work", instruction: "work", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["done"],
};

/** A brain whose every run succeeds: step_complete for a step turn, submit_verdict when verifying. */
const alwaysOk: Brain = {
  model: "ok",
  async compose() {
    return { draft: DRAFT };
  },
  async turn(req: TurnRequest): Promise<TurnResult> {
    const verifying = req.tools.some((t) => t.name === "submit_verdict");
    return {
      content: [
        verifying
          ? toolUse("submit_verdict", { passed: true, summary: "ok", criteria: [{ criterion: "done", met: true, evidence: "x" }] })
          : toolUse("step_complete", { summary: "done" }),
      ],
      stop_reason: "tool_use",
    };
  },
};

describe("SCALVS teams run in sequence", () => {
  let dir: string, server: Server, base: string;
  const call = (p: string, init: RequestInit = {}) =>
    fetch(`${base}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "teams-"));
    const ws = new WorkspaceInstrument(dir);
    const architect = new Architect({ brain: alwaysOk, instruments: [ws], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, token: "t", workspace: dir });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("chains the next agent as a follow-up when the first succeeds", async () => {
    const first = (await (await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "ship it", team: ["researcher", "writer"] }) })).json()) as { id: string; score: { goal: string } };
    expect(first.score.goal).toContain("SCALVS Researcher");
    // Wait for the follow-up (the Writer) to be created and finish.
    let writer: { id: string; parentRunId?: string; score: { goal: string }; status: string } | undefined;
    for (let i = 0; i < 100; i++) {
      const runs = (await (await call("/v1/runs?limit=20")).json()) as Array<{ id: string; parentRunId?: string; score: { goal: string }; status: string }>;
      writer = runs.find((r) => r.parentRunId === first.id);
      if (writer && ["succeeded", "rehearsed"].includes(writer.status)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(writer).toBeDefined();
    expect(writer!.score.goal).toContain("SCALVS Writer");
    expect(writer!.score.goal).toContain("ship it");
  });

  it("rejects a team with fewer than two known agents", async () => {
    expect((await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "x", team: ["researcher"] }) })).status).toBe(400);
    expect((await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "x", team: ["researcher", "nope"] }) })).status).toBe(400);
  });
});
