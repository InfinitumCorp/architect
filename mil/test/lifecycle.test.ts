import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArchitectMil } from "../src/service.js";
import { Ledger } from "../src/store.js";
import { MilError } from "../src/validate.js";
import type { OdinClient } from "../src/odin.js";
import { mil, planBody, roster, step } from "./helpers.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function releasedTask() {
  const engine = mil();
  await engine.acceptPlan(planBody());
  await engine.decompose("plan.example.1", {
    commanderId: "cdr.approve",
    authority: "auth.decompose",
    statement: "Break the approved plan into tasks.",
    id: "dec.decompose",
    at: "2026-12-13T07:00:00.000Z",
  });
  const id = "plan.example.1::line.aircraft";
  await engine.decide(id, step("pending_approval", 1, "cdr.approve"));
  await engine.decide(id, step("approved", 2, "cdr.approve"));
  await engine.decide(id, step("released", 3, "cdr.release"));
  return { engine, id };
}

describe("commander approval at every step", () => {
  it("keeps a task off the order list until a commander releases it", async () => {
    const engine = mil();
    await engine.acceptPlan(planBody());
    expect(await engine.orders()).toEqual([]);
    const tasks = await engine.decompose("plan.example.1", {
      commanderId: "cdr.example",
      authority: "auth.decompose",
      statement: "Break the approved plan into tasks.",
      id: "dec.decompose",
    });
    expect(tasks.map((task) => task.assetClass).sort()).toEqual(["aircraft", "person", "system"]);
    expect(tasks.every((task) => task.phase === "drafted")).toBe(true);
    expect(await engine.orders()).toEqual([]);
    const id = "plan.example.1::line.person";
    await engine.decide(id, step("pending_approval", 1));
    await engine.decide(id, step("approved", 2));
    expect(await engine.orders()).toEqual([]);
    const released = await engine.decide(id, step("released", 3));
    expect(released.phase).toBe("released");
    expect((await engine.orders()).map((task) => task.id)).toEqual([id]);
  });

  it("walks acknowledge, report and close as separate decisions", async () => {
    const { engine, id } = await releasedTask();
    await engine.decide(id, step("acknowledged", 4, "cdr.record"));
    await engine.decide(id, step("reported", 5, "cdr.record"));
    const closed = await engine.decide(id, step("closed", 6, "cdr.close"));
    expect(closed.phase).toBe("closed");
    expect(closed.decisions).toHaveLength(6);
    expect(await engine.verify()).toMatchObject({ ok: true });
  });

  it("refuses to reuse one decision for the next step", async () => {
    const { engine, id } = await releasedTask();
    const first = step("acknowledged", 4, "cdr.record");
    await engine.decide(id, first);
    await expect(engine.decide(id, { ...step("reported", 5, "cdr.record"), id: first.id })).rejects.toThrow(/already used/);
    expect((await engine.getTask(id)).phase).toBe("acknowledged");
  });

  it("a release commander cannot approve, and an approver cannot release", async () => {
    const engine = mil();
    await engine.acceptPlan(planBody());
    await expect(
      engine.decompose("plan.example.1", {
        commanderId: "cdr.release",
        authority: "auth.decompose",
        statement: "Break the approved plan into tasks.",
      }),
    ).rejects.toThrow(/does not hold the approve role/);
    await engine.decompose("plan.example.1", {
      commanderId: "cdr.approve",
      authority: "auth.decompose",
      statement: "Break the approved plan into tasks.",
      id: "dec.decompose",
    });
    const id = "plan.example.1::line.system";
    await engine.decide(id, step("pending_approval", 1, "cdr.approve"));
    await engine.decide(id, step("approved", 2, "cdr.approve"));
    await expect(engine.decide(id, step("released", 3, "cdr.approve"))).rejects.toThrow(/does not hold the release role/);
    expect((await engine.getTask(id)).phase).toBe("approved");
  });

  it("deny and revoke are terminal", async () => {
    const engine = mil();
    await engine.acceptPlan(planBody());
    await engine.decompose("plan.example.1", {
      commanderId: "cdr.example",
      authority: "auth.decompose",
      statement: "Break the approved plan into tasks.",
      id: "dec.decompose",
    });
    const denied = "plan.example.1::line.person";
    await engine.decide(denied, step("pending_approval", 1));
    await engine.decide(denied, step("denied", 2));
    await expect(engine.decide(denied, step("approved", 3))).rejects.toThrow(/cannot move/);
    const { engine: live, id } = await releasedTask();
    await live.decide(id, step("revoked", 4, "cdr.revoke"));
    expect(await live.orders()).toEqual([]);
    await expect(live.decide(id, step("acknowledged", 5, "cdr.record"))).rejects.toThrow(/cannot move/);
  });

  it("accepts the same plan twice and refuses a different body", async () => {
    const engine = mil();
    const first = await engine.acceptPlan(planBody());
    const second = await engine.acceptPlan(planBody());
    expect(second.receivedAt).toBe(first.receivedAt);
    await expect(engine.acceptPlan(planBody({ title: "A different plan" }))).rejects.toMatchObject({ code: "conflict" });
    expect(await engine.listPlans()).toHaveLength(1);
    expect((await engine.verify()).ok).toBe(true);
  });

  it("refuses a second decomposition", async () => {
    const engine = mil();
    await engine.acceptPlan(planBody());
    await engine.decompose("plan.example.1", {
      commanderId: "cdr.example",
      authority: "auth.decompose",
      statement: "Break the approved plan into tasks.",
      id: "dec.decompose",
    });
    await expect(
      engine.decompose("plan.example.1", {
        commanderId: "cdr.example",
        authority: "auth.again",
        statement: "Break the approved plan into tasks again.",
        id: "dec.again",
      }),
    ).rejects.toThrow(/already decomposed/);
    expect(await engine.listTasks()).toHaveLength(3);
  });

  it("refuses a plan whose approver is not on the roster", async () => {
    await expect(mil({ roster: { commanders: [] } }).acceptPlan(planBody())).rejects.toThrow(/not on the roster/);
    const body = planBody();
    (body.approval as { commanderId: string }).commanderId = "architect-mil";
    await expect(mil().acceptPlan(body)).rejects.toThrow(/cannot act as a commander/);
  });

  it("refuses unexpected fields and unknown asset classes", async () => {
    await expect(mil().acceptPlan(planBody({ weapons: "none" }))).rejects.toThrow(/unexpected fields/);
    const body = planBody();
    (body.lines as Array<Record<string, unknown>>)[0]!.assetClass = "vehicle";
    await expect(mil().acceptPlan(body)).rejects.toThrow(/not recognised/);
  });
});

describe("ledger", () => {
  it("reloads a file ledger and notices tampering", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "architect-mil-"));
    dirs.push(dir);
    let n = 0;
    const engine = await ArchitectMil.open(dir, roster(), { now: () => "2026-12-13T06:30:00.000Z", ids: () => `id.${n++}` });
    await engine.acceptPlan(planBody());
    const again = await ArchitectMil.open(dir, roster());
    expect((await again.listPlans())[0]?.id).toBe("plan.example.1");
    expect((await again.verify()).length).toBeGreaterThan(0);
    const file = path.join(dir, "ledger.json");
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace(/"hash": "[a-f0-9]{64}"/, `"hash": "${"0".repeat(64)}"`));
    await expect(Ledger.open(dir)).rejects.toThrow(/hash does not match|audit/);
  });

  it("refuses a ledger whose phase was edited without a decision", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "architect-mil-"));
    dirs.push(dir);
    const engine = await ArchitectMil.open(dir, roster(), { now: () => "2026-12-13T06:30:00.000Z", ids: () => "id.0" });
    await engine.acceptPlan(planBody());
    await engine.decompose("plan.example.1", {
      commanderId: "cdr.example",
      authority: "auth.decompose",
      statement: "Break the approved plan into tasks.",
      id: "dec.decompose",
    });
    const file = path.join(dir, "ledger.json");
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace(`"phase": "drafted"`, `"phase": "released"`));
    await expect(Ledger.open(dir)).rejects.toBeInstanceOf(MilError);
  });
});

describe("ODIN", () => {
  it("does not treat a field report as approval", async () => {
    const { engine, id } = await releasedTask();
    const noted = await engine.noteReport(id, "On the ground at the site.");
    expect(noted.phase).toBe("released");
    expect(noted.odin?.lastStatus).toBe("On the ground at the site.");
    expect((await engine.orders()).map((task) => task.id)).toEqual([id]);
  });

  it("refuses to push a task that has not been released", async () => {
    const engine = mil();
    await engine.acceptPlan(planBody());
    await engine.decompose("plan.example.1", {
      commanderId: "cdr.example",
      authority: "auth.decompose",
      statement: "Break the approved plan into tasks.",
      id: "dec.decompose",
    });
    const client: OdinClient = {
      async pullPlans() {
        return [];
      },
      async pushOrder() {
        throw new Error("should not be called");
      },
      async pushStatus() {
        throw new Error("should not be called");
      },
    };
    await expect(engine.pushOrder("plan.example.1::line.person", client)).rejects.toThrow(/released/);
    await expect(engine.noteReport("plan.example.1::line.person", "early")).rejects.toThrow(/released/);
  });

  it("pushes a released order once and syncs a later commander phase", async () => {
    const { engine, id } = await releasedTask();
    const pushed: string[] = [];
    const client: OdinClient = {
      async pullPlans() {
        return [];
      },
      async pushOrder(order) {
        pushed.push(order.taskId);
        expect(order.assetClass).toBe("aircraft");
        expect(order.releasedBy).toBe("cdr.release");
        return { odinRef: "odin.hawk.1" };
      },
      async pushStatus(status) {
        expect(status.phase).toBe("acknowledged");
        expect(status.taskId).toBe(id);
      },
    };
    const order = await engine.pushOrder(id, client);
    expect(order.taskId).toBe(id);
    const again = await engine.pushOrder(id, {
      ...client,
      async pushOrder() {
        throw new Error("second push");
      },
    });
    expect(again.taskId).toBe(id);
    expect(pushed).toEqual([id]);
    expect((await engine.getTask(id)).odin?.ref).toBe("odin.hawk.1");
    await engine.decide(id, step("acknowledged", 4, "cdr.record"));
    await engine.syncStatus(id, client);
    expect((await engine.verify()).ok).toBe(true);
  });
});
