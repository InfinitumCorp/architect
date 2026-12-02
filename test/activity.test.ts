import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActivityLog } from "../src/activity.js";

describe("ActivityLog", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "act-")); });
  afterEach(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("records entries newest-first, scoped per owner, and persists", async () => {
    const a = new ActivityLog(dir);
    await a.record({ owner: "will", kind: "skill.saved", text: "Saved skill /standup" });
    await a.record({ owner: "will", kind: "run.started", text: "Researcher run started", runId: "run_1", agent: "researcher" });
    await a.record({ owner: "ada", kind: "memory.remembered", text: "someone else" });

    const mine = await a.list("will");
    expect(mine.map((e) => e.text)).toEqual(["Researcher run started", "Saved skill /standup"]);
    expect(mine[0]).toMatchObject({ kind: "run.started", runId: "run_1", agent: "researcher" });
    expect((await a.list("ada")).length).toBe(1);
    // A fresh instance reads the same silo.
    expect((await new ActivityLog(dir).list("will")).length).toBe(2);
    // Admin view spans owners.
    expect((await a.listAll()).length).toBe(3);
  });

  it("clears one owner's trail without touching others", async () => {
    const a = new ActivityLog(dir);
    await a.record({ owner: "will", kind: "run.started", text: "x" });
    await a.record({ owner: "ada", kind: "run.started", text: "y" });
    expect((await a.clear("will")).cleared).toBe(1);
    expect(await a.list("will")).toEqual([]);
    expect((await a.list("ada")).length).toBe(1);
  });

  it("honours the list limit", async () => {
    const a = new ActivityLog(dir);
    for (let i = 0; i < 5; i++) await a.record({ owner: "will", kind: "run.started", text: `r${i}` });
    expect((await a.list("will", 2)).map((e) => e.text)).toEqual(["r4", "r3"]);
  });
});
