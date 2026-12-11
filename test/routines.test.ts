import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RoutineStore } from "../src/routines.js";

describe("RoutineStore", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "rtn-")); });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("saves routines, clamps the interval, and sets nextRunAt when enabled", async () => {
    const s = new RoutineStore(dir);
    const r = await s.save({ owner: "will", name: "Daily digest", task: "/standup", agent: "writer", everyMinutes: 1 });
    // Interval floored to 5 minutes.
    expect(r.everyMinutes).toBe(5);
    expect(r.enabled).toBe(true);
    expect(r.nextRunAt).toBeTruthy();
    expect(r.agent).toBe("writer");
    // On-demand routine (no interval) has no nextRunAt.
    const od = await s.save({ owner: "will", name: "Ad hoc", task: "do a thing" });
    expect(od.everyMinutes).toBeUndefined();
    expect(od.nextRunAt).toBeUndefined();
  });

  it("keeps the next run when only the task is edited", async () => {
    const s = new RoutineStore(dir);
    const r = await s.save({ owner: "will", name: "Digest", task: "a", everyMinutes: 60 });
    await s.markRan(r.id, Date.now() - 50 * 60_000); // due in ten minutes
    const due = (await s.get("will", r.id))!.nextRunAt;
    const edited = await s.save({ owner: "will", id: r.id, name: "Digest", task: "b", everyMinutes: 60 });
    expect(edited.task).toBe("b");
    expect(edited.nextRunAt).toBe(due);
    // A new interval starts the schedule afresh.
    expect((await s.save({ owner: "will", id: r.id, name: "Digest", task: "b", everyMinutes: 30 })).nextRunAt).not.toBe(due);
  });

  it("requires a name and a task", async () => {
    const s = new RoutineStore(dir);
    await expect(s.save({ owner: "will", name: "", task: "x" })).rejects.toThrow(/name/);
    await expect(s.save({ owner: "will", name: "x", task: "  " })).rejects.toThrow(/task/);
  });

  it("updates in place by name, lists per owner, removes owner-scoped", async () => {
    const s = new RoutineStore(dir);
    const a = await s.save({ owner: "will", name: "digest", task: "v1" });
    await s.save({ owner: "will", name: "digest", task: "v2" });
    const list = await s.list("will");
    expect(list.length).toBe(1);
    expect(list[0].task).toBe("v2");
    expect(await s.list("ada")).toEqual([]);
    expect((await s.remove("ada", a.id)).removed).toBe(false);
    expect((await s.remove("will", a.id)).removed).toBe(true);
    expect(await s.list("will")).toEqual([]);
  });

  it("reports due routines and reschedules after a run", async () => {
    const s = new RoutineStore(dir);
    const r = await s.save({ owner: "will", name: "d", task: "t", everyMinutes: 5 });
    // Not due yet (nextRunAt ~5 min out).
    expect((await s.due()).length).toBe(0);
    // Due when we look far enough ahead.
    expect((await s.due(Date.now() + 6 * 60_000)).length).toBe(1);
    await s.markRan(r.id);
    const after = await s.get("will", r.id);
    expect(after?.lastRunAt).toBeTruthy();
    expect(new Date(after!.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
    // Persists across instances.
    expect((await new RoutineStore(dir).get("will", r.id))?.task).toBe("t");
  });
});
