import { isPayload, verifyChain, type AuditRecord, type Json } from "./audit.js";
import { planSeal } from "./schema.js";
import { isLegalTransition } from "./gate.js";
import type { ApprovedPlan, Task, TaskPhase } from "./types.js";
import { MilError, requireObject, requireTime } from "./validate.js";

export interface LedgerState {
  version: 1;
  plans: ApprovedPlan[];
  tasks: Task[];
  audit: AuditRecord[];
}

export function emptyState(): LedgerState {
  return { version: 1, plans: [], tasks: [], audit: [] };
}

function bad(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

function payloadObject(record: AuditRecord): { [key: string]: Json } | null {
  return isPayload(record.payload) ? record.payload : null;
}

function text(payload: { [key: string]: Json }, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" ? value : null;
}

const REJECTIONS = new Set([
  "plan.rejected",
  "plan.decompose.rejected",
  "task.decision.rejected",
  "odin.order.rejected",
  "odin.report.rejected",
  "odin.sync.rejected",
]);

/**
 * The ledger is consistent when the hash chain holds and every plan, task,
 * decision and ODIN mark is the same fact the audit recorded.
 */
export function verifyLedger(state: LedgerState): { ok: true } | { ok: false; reason: string } {
  if (state.version !== 1) return bad("ledger version is not 1");
  const chain = verifyChain(state.audit);
  if (!chain.ok) return bad(`audit ${chain.reason} at ${chain.index}`);

  const planIds = new Set<string>();
  for (const plan of state.plans) {
    if (planIds.has(plan.id)) return bad(`duplicate plan ${plan.id}`);
    planIds.add(plan.id);
  }

  const taskIds = new Set<string>();
  const decisionIds = new Set<string>();
  for (const task of state.tasks) {
    if (taskIds.has(task.id)) return bad(`duplicate task ${task.id}`);
    taskIds.add(task.id);
    if (!planIds.has(task.planId)) return bad(`task ${task.id} has no plan`);
    if (task.id !== `${task.planId}::${task.lineId}`) return bad(`task ${task.id} id does not match its plan and line`);
    let phase: TaskPhase = "drafted";
    for (const decision of task.decisions) {
      if (decision.taskId !== task.id) return bad(`decision ${decision.id} is on the wrong task`);
      if (decision.from !== phase || !isLegalTransition(phase, decision.to)) {
        return bad(`decision ${decision.id} does not continue ${task.id}`);
      }
      if (decisionIds.has(decision.id)) return bad(`duplicate decision ${decision.id}`);
      decisionIds.add(decision.id);
      phase = decision.to;
    }
    if (phase !== task.phase) return bad(`task ${task.id} phase does not match its decisions`);
    if (task.odin?.ref && !task.decisions.some((decision) => decision.to === "released")) {
      return bad(`task ${task.id} was issued to ODIN before a commander released it`);
    }
  }

  for (const plan of state.plans) {
    const lineIds = new Set(plan.lines.map((line) => line.id));
    if (lineIds.size !== plan.lines.length) return bad(`plan ${plan.id} repeats a line`);
    const owned = state.tasks.filter((task) => task.planId === plan.id);
    if (!plan.decomposition) {
      if (owned.length) return bad(`plan ${plan.id} has tasks but was not decomposed`);
      continue;
    }
    if (decisionIds.has(plan.decomposition.id)) return bad(`decomposition ${plan.decomposition.id} reuses a decision id`);
    decisionIds.add(plan.decomposition.id);
    if (owned.map((task) => task.id).join() !== plan.decomposition.taskIds.join()) {
      return bad(`plan ${plan.id} task list does not match its decomposition`);
    }
    for (const task of owned) {
      const line = plan.lines.find((item) => item.id === task.lineId);
      if (!line) return bad(`task ${task.id} line is missing from the plan`);
      if (
        task.summary !== line.summary ||
        task.assetClass !== line.assetClass ||
        task.assignee !== line.assignee ||
        task.effect !== line.effect ||
        task.instruction !== line.instruction ||
        task.constraints.join("\n") !== plan.constraints.join("\n")
      ) {
        return bad(`task ${task.id} does not match its plan line`);
      }
    }
  }

  const acceptedPlans = new Set<string>();
  const decomposed = new Set<string>();
  const auditedDecisions = new Set<string>();
  const lastReport = new Map<string, { status: string; at: string }>();
  const pushed = new Map<string, { odinRef: string; at: string; commanderId: string }>();

  for (const record of state.audit) {
    const payload = payloadObject(record);
    if (!payload) return bad(`audit ${record.index} payload is not an object`);
    try {
      requireTime(record.at, "audit.at");
    } catch (error) {
      if (error instanceof MilError) return bad(`audit ${record.index} has a bad timestamp`);
      throw error;
    }
    if (record.kind === "plan.accepted") {
      const planId = text(payload, "planId");
      const commanderId = text(payload, "commanderId");
      const contentHash = text(payload, "contentHash");
      const plan = state.plans.find((item) => item.id === planId);
      if (!planId || !plan || !commanderId || !contentHash) return bad(`audit accepted a plan that is not in the ledger`);
      if (contentHash !== planSeal(plan)) return bad(`plan ${planId} content does not match the audit`);
      if (commanderId !== plan.approval.commanderId) return bad(`plan ${planId} approver does not match the audit`);
      acceptedPlans.add(planId);
    } else if (record.kind === "plan.decomposed") {
      const planId = text(payload, "planId");
      const plan = state.plans.find((item) => item.id === planId);
      if (!planId || !plan?.decomposition) return bad(`audit decomposed a plan that is not decomposed`);
      const taskIds = payload.taskIds;
      if (
        text(payload, "decisionId") !== plan.decomposition.id ||
        text(payload, "commanderId") !== plan.decomposition.commanderId ||
        text(payload, "statement") !== plan.decomposition.statement ||
        text(payload, "authority") !== plan.decomposition.authority ||
        !Array.isArray(taskIds) ||
        taskIds.join() !== plan.decomposition.taskIds.join()
      ) {
        return bad(`plan ${planId} decomposition does not match the audit`);
      }
      decomposed.add(planId);
    } else if (record.kind === "task.decision.accepted") {
      const decisionId = text(payload, "decisionId");
      const task = state.tasks.find((item) => item.id === text(payload, "taskId"));
      const decision = task?.decisions.find((item) => item.id === decisionId);
      if (!decisionId || !decision) return bad(`audit decision ${decisionId ?? "?"} is not on the task`);
      if (
        decision.from !== text(payload, "from") ||
        decision.to !== text(payload, "to") ||
        decision.commanderId !== text(payload, "commanderId") ||
        decision.statement !== text(payload, "statement") ||
        decision.authority !== text(payload, "authority")
      ) {
        return bad(`audit decision ${decisionId} does not match the task`);
      }
      auditedDecisions.add(decisionId);
    } else if (record.kind === "odin.order.pushed") {
      const taskId = text(payload, "taskId");
      const odinRef = text(payload, "odinRef");
      const commanderId = text(payload, "commanderId");
      if (!taskId || !odinRef || !commanderId) return bad(`audit ${record.index} push is incomplete`);
      pushed.set(taskId, { odinRef, at: record.at, commanderId });
    } else if (record.kind === "odin.report.noted") {
      const taskId = text(payload, "taskId");
      const status = text(payload, "status");
      if (!taskId || !status) return bad(`audit ${record.index} report is incomplete`);
      lastReport.set(taskId, { status, at: record.at });
    } else if (record.kind === "odin.status.pushed") {
      const taskId = text(payload, "taskId");
      const phase = text(payload, "phase");
      if (!taskId || !phase) return bad(`audit ${record.index} status push is incomplete`);
      const task = state.tasks.find((item) => item.id === taskId);
      const occupied = new Set<string>(["drafted", ...(task?.decisions.map((decision) => decision.to) ?? [])]);
      if (!task || !occupied.has(phase)) return bad(`task ${taskId} status push is not a phase that task has been in`);
    } else if (REJECTIONS.has(record.kind)) {
      if (typeof payload.reason !== "string" || payload.reason.length === 0) {
        return bad(`audit ${record.index} rejection has no reason`);
      }
    } else {
      return bad(`unknown audit kind ${record.kind}`);
    }
  }

  for (const plan of state.plans) {
    if (!acceptedPlans.has(plan.id)) return bad(`plan ${plan.id} is not in the audit`);
    if (Boolean(plan.decomposition) !== decomposed.has(plan.id)) {
      return bad(`plan ${plan.id} decomposition does not match the audit`);
    }
  }
  for (const task of state.tasks) {
    for (const decision of task.decisions) {
      if (!auditedDecisions.has(decision.id)) return bad(`decision ${decision.id} is not in the audit`);
    }
    const push = pushed.get(task.id);
    if ((task.odin?.ref ?? undefined) !== push?.odinRef) return bad(`task ${task.id} ODIN ref does not match the audit`);
    if (push && task.odin?.pushedAt !== push.at) return bad(`task ${task.id} ODIN push time does not match the audit`);
    if (push) {
      const release = task.decisions.find((decision) => decision.to === "released");
      if (!release || release.commanderId !== push.commanderId) {
        return bad(`task ${task.id} was pushed for a commander who did not release it`);
      }
    }
    const report = lastReport.get(task.id);
    if ((task.odin?.lastStatus ?? undefined) !== report?.status) {
      return bad(`task ${task.id} ODIN report does not match the audit`);
    }
    if (report && task.odin?.lastStatusAt !== report.at) {
      return bad(`task ${task.id} ODIN report time does not match the audit`);
    }
  }
  for (const taskId of pushed.keys()) {
    if (!taskIds.has(taskId)) return bad(`audit pushed unknown task ${taskId}`);
  }
  for (const taskId of lastReport.keys()) {
    if (!taskIds.has(taskId)) return bad(`audit noted a report for unknown task ${taskId}`);
  }
  return { ok: true };
}

export function readAuditRecord(input: unknown, index: number): AuditRecord {
  const obj = requireObject(input, `audit[${index}]`);
  const { index: recorded, prev, hash, kind, at, payload } = obj;
  if (recorded !== index) throw new MilError(`audit[${index}] index does not follow`);
  if (typeof prev !== "string" || typeof hash !== "string" || typeof kind !== "string") {
    throw new MilError(`audit[${index}] is incomplete`);
  }
  const atTime = requireTime(at, `audit[${index}].at`);
  if (!isPayload(payload)) throw new MilError(`audit[${index}] payload is not an object`);
  return { index, prev, hash, kind, at: atTime, payload };
}
