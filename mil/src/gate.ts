import type { Roster } from "./roster.js";
import { requireRole } from "./roster.js";
import {
  TASK_PHASES,
  type CommanderRole,
  type DecisionRequest,
  type Task,
  type TaskDecision,
  type TaskPhase,
} from "./types.js";
import { MilError, requireCommanderId, requireString, requireTime, requireId } from "./validate.js";

/**
 * Legal steps. Each one is a separate commander decision. There is no edge
 * that jumps from a draft to a released order.
 */
const NEXT: Record<TaskPhase, readonly TaskPhase[]> = {
  drafted: ["pending_approval"],
  pending_approval: ["approved", "denied"],
  approved: ["released", "revoked"],
  released: ["acknowledged", "revoked"],
  acknowledged: ["reported", "revoked"],
  reported: ["closed", "revoked"],
  closed: [],
  denied: [],
  revoked: [],
};

export function isLegalTransition(from: TaskPhase, to: TaskPhase): boolean {
  return NEXT[from].includes(to);
}

export function roleFor(to: TaskPhase): CommanderRole {
  switch (to) {
    case "pending_approval":
    case "approved":
    case "denied":
      return "approve";
    case "released":
      return "release";
    case "acknowledged":
    case "reported":
      return "record";
    case "closed":
      return "close";
    case "revoked":
      return "revoke";
    default:
      throw new MilError(`${to} is not a commander decision`);
  }
}

export function isPhase(value: unknown): value is TaskPhase {
  return typeof value === "string" && (TASK_PHASES as readonly string[]).includes(value);
}

/**
 * Pure decision. The same task, roster and request always produce the same
 * next task, or the same refusal. The caller supplies the decision id and time.
 */
export function assessDecision(task: Task, roster: Roster, request: DecisionRequest, stamp: { id: string; at: string }): Task {
  if (!isPhase(request.to)) throw new MilError("to must name a task phase");
  if (!isLegalTransition(task.phase, request.to)) {
    throw new MilError(`cannot move ${task.id} from ${task.phase} to ${request.to}`);
  }
  const commanderId = requireCommanderId(request.commanderId);
  requireRole(roster, commanderId, roleFor(request.to));
  const decision: TaskDecision = {
    id: requireId(stamp.id, "id"),
    taskId: task.id,
    from: task.phase,
    to: request.to,
    commanderId,
    at: requireTime(stamp.at, "at"),
    authority: requireString(request.authority, "authority", 200),
    statement: requireString(request.statement, "statement", 4000),
    accepted: true,
  };
  return { ...task, phase: request.to, decisions: [...task.decisions, decision], updatedAt: decision.at };
}
