import { sha256, canonical } from "./canonical.js";
import {
  ASSET_CLASSES,
  TASK_EFFECTS,
  TASK_PHASES,
  type ApprovedPlan,
  type AssetClass,
  type CommanderApproval,
  type Decomposition,
  type PlanLine,
  type Task,
  type TaskDecision,
  type TaskEffect,
  type TaskOdin,
  type TaskPhase,
} from "./types.js";
import { exactKeys, MilError, requireId, requireObject, requireString, requireTime } from "./validate.js";

const APPROVAL_KEYS = ["commanderId", "at", "authority", "statement"];
const LINE_KEYS = ["id", "summary", "assetClass", "assignee", "effect", "instruction"];
const PLAN_KEYS = ["id", "title", "objective", "approval", "constraints", "lines", "odinRef"];
const STORED_PLAN_KEYS = [...PLAN_KEYS, "receivedAt", "decomposition"];
const DECOMPOSITION_KEYS = ["id", "commanderId", "at", "authority", "statement", "taskIds"];
const DECISION_KEYS = ["id", "taskId", "from", "to", "commanderId", "at", "authority", "statement", "accepted"];
const ODIN_KEYS = ["ref", "pushedAt", "lastStatus", "lastStatusAt"];
const TASK_KEYS = [
  "id",
  "planId",
  "lineId",
  "summary",
  "assetClass",
  "assignee",
  "effect",
  "instruction",
  "constraints",
  "phase",
  "decisions",
  "odin",
  "createdAt",
  "updatedAt",
];

function asEnum<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new MilError(`${label} is not recognised`);
  }
  return value as T;
}

function readConstraints(value: unknown): string[] {
  if (!Array.isArray(value)) throw new MilError("constraints must be a list");
  if (value.length > 20) throw new MilError("constraints has too many entries");
  return value.map((item, index) => requireString(item, `constraints[${index}]`, 500));
}

function readApproval(value: unknown): CommanderApproval {
  const obj = requireObject(value, "approval");
  exactKeys(obj, APPROVAL_KEYS, "approval");
  return {
    commanderId: requireId(obj.commanderId, "approval.commanderId"),
    at: requireTime(obj.at, "approval.at"),
    authority: requireString(obj.authority, "approval.authority", 200),
    statement: requireString(obj.statement, "approval.statement", 4000),
  };
}

function readLine(value: unknown, index: number): PlanLine {
  const obj = requireObject(value, `lines[${index}]`);
  exactKeys(obj, LINE_KEYS, `lines[${index}]`);
  return {
    id: requireId(obj.id, `lines[${index}].id`),
    summary: requireString(obj.summary, `lines[${index}].summary`, 200),
    assetClass: asEnum(obj.assetClass, ASSET_CLASSES, `lines[${index}].assetClass`),
    assignee: requireId(obj.assignee, `lines[${index}].assignee`),
    effect: asEnum(obj.effect, TASK_EFFECTS, `lines[${index}].effect`),
    instruction: requireString(obj.instruction, `lines[${index}].instruction`, 4000),
  };
}

function readLines(value: unknown): PlanLine[] {
  if (!Array.isArray(value)) throw new MilError("lines must be a list");
  if (value.length < 1) throw new MilError("lines must name at least one task");
  if (value.length > 40) throw new MilError("lines has too many entries");
  const lines = value.map((item, index) => readLine(item, index));
  const seen = new Set<string>();
  for (const line of lines) {
    if (seen.has(line.id)) throw new MilError(`duplicate line ${line.id}`);
    seen.add(line.id);
  }
  return lines;
}

function readPlanBody(obj: Record<string, unknown>): Omit<ApprovedPlan, "receivedAt" | "decomposition"> {
  const constraints = obj.constraints === undefined ? [] : readConstraints(obj.constraints);
  const plan: Omit<ApprovedPlan, "receivedAt" | "decomposition"> = {
    id: requireId(obj.id, "id"),
    title: requireString(obj.title, "title", 200),
    objective: requireString(obj.objective, "objective", 4000),
    approval: readApproval(obj.approval),
    constraints,
    lines: readLines(obj.lines),
  };
  if (obj.odinRef !== undefined) plan.odinRef = requireId(obj.odinRef, "odinRef");
  return plan;
}

/** A plan as a caller or ODIN sends it. `receivedAt` is stamped by MIL. */
export function readIncomingPlan(input: unknown, receivedAt: string): ApprovedPlan {
  const obj = requireObject(input, "plan");
  exactKeys(obj, PLAN_KEYS, "plan");
  return { ...readPlanBody(obj), receivedAt: requireTime(receivedAt, "receivedAt") };
}

function readStringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new MilError(`${label} must be a list of strings`);
  }
  return value as string[];
}

function readDecomposition(value: unknown): Decomposition {
  const obj = requireObject(value, "decomposition");
  exactKeys(obj, DECOMPOSITION_KEYS, "decomposition");
  return {
    id: requireId(obj.id, "decomposition.id"),
    commanderId: requireId(obj.commanderId, "decomposition.commanderId"),
    at: requireTime(obj.at, "decomposition.at"),
    authority: requireString(obj.authority, "decomposition.authority", 200),
    statement: requireString(obj.statement, "decomposition.statement", 4000),
    taskIds: readStringList(obj.taskIds, "decomposition.taskIds"),
  };
}

export function readStoredPlan(input: unknown): ApprovedPlan {
  const obj = requireObject(input, "plan");
  exactKeys(obj, STORED_PLAN_KEYS, "plan");
  const plan: ApprovedPlan = { ...readPlanBody(obj), receivedAt: requireTime(obj.receivedAt, "receivedAt") };
  if (obj.decomposition !== undefined) plan.decomposition = readDecomposition(obj.decomposition);
  return plan;
}

function readDecision(value: unknown, index: number): TaskDecision {
  const obj = requireObject(value, `decisions[${index}]`);
  exactKeys(obj, DECISION_KEYS, `decisions[${index}]`);
  if (obj.accepted !== true) throw new MilError(`decisions[${index}] was not accepted`);
  return {
    id: requireId(obj.id, `decisions[${index}].id`),
    taskId: requireString(obj.taskId, `decisions[${index}].taskId`, 200),
    from: asEnum(obj.from, TASK_PHASES, `decisions[${index}].from`),
    to: asEnum(obj.to, TASK_PHASES, `decisions[${index}].to`),
    commanderId: requireId(obj.commanderId, `decisions[${index}].commanderId`),
    at: requireTime(obj.at, `decisions[${index}].at`),
    authority: requireString(obj.authority, `decisions[${index}].authority`, 200),
    statement: requireString(obj.statement, `decisions[${index}].statement`, 4000),
    accepted: true,
  };
}

function readOdin(value: unknown): TaskOdin {
  const obj = requireObject(value, "odin");
  exactKeys(obj, ODIN_KEYS, "odin");
  const odin: TaskOdin = {};
  if (obj.ref !== undefined) odin.ref = requireId(obj.ref, "odin.ref");
  if (obj.pushedAt !== undefined) odin.pushedAt = requireTime(obj.pushedAt, "odin.pushedAt");
  if (obj.lastStatus !== undefined) odin.lastStatus = requireString(obj.lastStatus, "odin.lastStatus", 500);
  if (obj.lastStatusAt !== undefined) odin.lastStatusAt = requireTime(obj.lastStatusAt, "odin.lastStatusAt");
  return odin;
}

export function readStoredTask(input: unknown): Task {
  const obj = requireObject(input, "task");
  exactKeys(obj, TASK_KEYS, "task");
  if (!Array.isArray(obj.decisions)) throw new MilError("decisions must be a list");
  const task: Task = {
    id: requireString(obj.id, "task.id", 200),
    planId: requireId(obj.planId, "task.planId"),
    lineId: requireId(obj.lineId, "task.lineId"),
    summary: requireString(obj.summary, "task.summary", 200),
    assetClass: asEnum(obj.assetClass, ASSET_CLASSES, "task.assetClass") as AssetClass,
    assignee: requireId(obj.assignee, "task.assignee"),
    effect: asEnum(obj.effect, TASK_EFFECTS, "task.effect") as TaskEffect,
    instruction: requireString(obj.instruction, "task.instruction", 4000),
    constraints: readConstraints(obj.constraints),
    phase: asEnum(obj.phase, TASK_PHASES, "task.phase") as TaskPhase,
    decisions: obj.decisions.map((item, index) => readDecision(item, index)),
    createdAt: requireTime(obj.createdAt, "task.createdAt"),
    updatedAt: requireTime(obj.updatedAt, "task.updatedAt"),
  };
  if (obj.odin !== undefined) task.odin = readOdin(obj.odin);
  return task;
}

/** Seal of the approved content. Receipt time and decomposition are not part of it. */
export function planSeal(plan: ApprovedPlan): string {
  return sha256(
    canonical({
      seal: 1,
      id: plan.id,
      title: plan.title,
      objective: plan.objective,
      approval: plan.approval,
      constraints: plan.constraints,
      lines: plan.lines,
      odinRef: plan.odinRef ?? null,
    }),
  );
}

export function taskId(planId: string, lineId: string): string {
  return `${planId}::${lineId}`;
}
