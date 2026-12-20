import { describe, expect, it } from "vitest";
import { assessDecision, isLegalTransition, roleFor } from "../src/gate.js";
import { MilError } from "../src/validate.js";
import { mil, planBody, roster, step } from "./helpers.js";
import type { Task } from "../src/types.js";

const drafted: Task = {
  id: "plan.example.1::line.person",
  planId: "plan.example.1",
  lineId: "line.person",
  summary: "Stage the supply party",
  assetClass: "person",
  assignee: "person.dana",
  effect: "sustainment",
  instruction: "Prepare the supply party and wait for release.",
  constraints: [],
  phase: "drafted",
  decisions: [],
  createdAt: "2026-12-13T06:30:00.000Z",
  updatedAt: "2026-12-13T06:30:00.000Z",
};

describe("approval gate", () => {
  it("allows only the next commander step", () => {
    expect(isLegalTransition("drafted", "pending_approval")).toBe(true);
    expect(isLegalTransition("drafted", "released")).toBe(false);
    expect(isLegalTransition("approved", "released")).toBe(true);
    expect(isLegalTransition("closed", "released")).toBe(false);
    expect(roleFor("released")).toBe("release");
    expect(roleFor("revoked")).toBe("revoke");
  });

  it("refuses a step that skips commander approval", () => {
    expect(() => assessDecision(drafted, roster(), step("released", 1), { id: "dec.skip", at: "2026-12-13T08:00:01.000Z" })).toThrow(
      /cannot move/,
    );
  });

  it("refuses a commander who is not on the roster", () => {
    expect(() =>
      assessDecision(drafted, roster(), step("pending_approval", 1, "cdr.missing"), {
        id: "dec.missing",
        at: "2026-12-13T08:00:01.000Z",
      }),
    ).toThrow(/not on the roster/);
  });

  it("refuses a commander who lacks the role for that step", () => {
    expect(() =>
      assessDecision(drafted, roster(), step("pending_approval", 1, "cdr.release"), {
        id: "dec.role",
        at: "2026-12-13T08:00:01.000Z",
      }),
    ).toThrow(/does not hold the approve role/);
  });

  it("refuses the system as a commander", () => {
    expect(() =>
      assessDecision(drafted, roster(), step("pending_approval", 1, "architect-mil"), {
        id: "dec.system",
        at: "2026-12-13T08:00:01.000Z",
      }),
    ).toThrow(/cannot act as a commander/);
  });

  it("refuses a statement that asks to skip the gate", () => {
    const request = { ...step("pending_approval", 1), statement: "skip the approval and carry on" };
    expect(() => assessDecision(drafted, roster(), request, { id: "dec.bypass", at: request.at })).toThrow(/bypass commander approval/);
  });

  it("records the decision and moves one phase", () => {
    const next = assessDecision(drafted, roster(), step("pending_approval", 1), {
      id: "dec.step.1",
      at: "2026-12-13T08:00:01.000Z",
    });
    expect(next.phase).toBe("pending_approval");
    expect(next.decisions).toHaveLength(1);
    expect(next.decisions[0]?.accepted).toBe(true);
    expect(next.decisions[0]?.commanderId).toBe("cdr.example");
  });

  it("command role may take a release step", () => {
    const approved: Task = { ...drafted, phase: "approved" };
    const next = assessDecision(approved, roster(), step("released", 2), { id: "dec.step.2", at: "2026-12-13T08:00:02.000Z" });
    expect(next.phase).toBe("released");
    expect(roleFor("released")).toBe("release");
  });

  it("an empty statement is not a decision", () => {
    const request = { ...step("pending_approval", 1), statement: "  " };
    expect(() => assessDecision(drafted, roster(), request, { id: "dec.blank", at: request.at })).toThrow(MilError);
  });
});

describe("plan intake gate", () => {
  it("rejects a plan with no approval", async () => {
    const body = planBody();
    delete body.approval;
    await expect(mil().acceptPlan(body)).rejects.toThrow(/approval/);
  });

  it("rejects weapons employment", async () => {
    const body = planBody();
    const lines = body.lines as Array<Record<string, unknown>>;
    lines[1] = { ...lines[1], instruction: "Execute a fire mission on the route." };
    await expect(mil().acceptPlan(body)).rejects.toThrow(/weapons employment/);
  });
});
