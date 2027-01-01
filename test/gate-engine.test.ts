import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Conductor } from "../src/conductor.js";
import type { ScoreDraft } from "../src/brain.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { ScriptedBrain, toolUse } from "./helpers.js";

const draft: ScoreDraft = {
  summary: "Write a file",
  permissions: ["workspace.read", "workspace.write"],
  startUrl: null,
  steps: [{ title: "Write", instruction: "Write a.txt", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["a.txt exists"],
};

let dir: string;
let ws: WorkspaceInstrument;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "conductor-gate-"));
  ws = new WorkspaceInstrument(path.join(dir, "ws"));
  await mkdir(ws.root, { recursive: true });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const make = (brain: ScriptedBrain) => new Conductor({ brain, instruments: [ws], dataDir: path.join(dir, "data") });

describe("cancel", () => {
  it("during a model call stops the actions that call returns", async () => {
    let conductor!: Conductor;
    let runId = "";
    const brain = new ScriptedBrain(draft, [
      () => {
        conductor.cancel(runId);
        return [toolUse("workspace_write", { path: "a.txt", content: "x" })];
      },
    ]);
    conductor = make(brain);
    const run = await conductor.start("Write a.txt", { autonomy: "autopilot" });
    runId = run.id;
    const done = await conductor.perform(run);
    expect(done.status).not.toBe("succeeded");
    expect(done.actions).toHaveLength(0);
    expect(existsSync(path.join(ws.root, "a.txt"))).toBe(false);
  });
});

describe("recover", () => {
  it("does not perform a plan that is still waiting for review", async () => {
    const brain = new ScriptedBrain(draft, []);
    const conductor = make(brain);
    const run = await conductor.start("Write a.txt", { review: "request_review" });
    expect(conductor.awaitingPlanReview(run)).toBe(true);
    await expect(conductor.recover(run.id)).rejects.toThrow(/plan review/);
    expect(brain.requests).toHaveLength(0);
  });
});

describe("follow-up runs", () => {
  it("keep the session's spending limit, host rules and owner", async () => {
    const conductor = make(new ScriptedBrain(draft, []));
    const parent = await conductor.start("Write a.txt", { budgetUsd: 1, hosts: { block: ["evil.example"] }, owner: "ada" });
    const child = await conductor.followUp(parent.id, "Again", { budgetUsd: undefined, hosts: undefined });
    expect(child.budgetUsd).toBe(1);
    expect(child.score.hosts).toEqual(parent.score.hosts);
    expect(child.owner).toBe("ada");
    expect((await conductor.followUp(parent.id, "Bigger", { budgetUsd: 5 })).budgetUsd).toBe(5);
  });
});
