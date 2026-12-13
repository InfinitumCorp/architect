/**
 * Vocabulary of :\ARCHITECT\ MIL, the ODIN Decide layer.
 *
 * A plan arrives already approved. MIL turns each of its lines into a task for
 * a person, an aircraft, or a system. Every later step needs its own commander
 * decision. Nothing in this edition tasks weapons employment.
 */

export const ASSET_CLASSES = ["person", "aircraft", "system"] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

/** Effects this edition will task. Weapons employment is not one of them. */
export const TASK_EFFECTS = [
  "movement",
  "sustainment",
  "communications",
  "information",
  "support",
  "protection",
] as const;
export type TaskEffect = (typeof TASK_EFFECTS)[number];

export const TASK_PHASES = [
  "drafted",
  "pending_approval",
  "approved",
  "released",
  "acknowledged",
  "reported",
  "closed",
  "denied",
  "revoked",
] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];

/**
 * `command` holds every role. The others are the single step they may take.
 * Release is separate from approval so the person who approves a task is not
 * assumed to have issued it.
 */
export const COMMANDER_ROLES = ["command", "approve", "release", "record", "close", "revoke"] as const;
export type CommanderRole = (typeof COMMANDER_ROLES)[number];

export interface CommanderApproval {
  commanderId: string;
  at: string;
  authority: string;
  statement: string;
}

export interface PlanLine {
  id: string;
  summary: string;
  assetClass: AssetClass;
  assignee: string;
  effect: TaskEffect;
  instruction: string;
}

export interface Decomposition {
  id: string;
  commanderId: string;
  at: string;
  authority: string;
  statement: string;
  taskIds: string[];
}

export interface ApprovedPlan {
  id: string;
  title: string;
  objective: string;
  approval: CommanderApproval;
  constraints: string[];
  lines: PlanLine[];
  odinRef?: string;
  /** Stamped by MIL when the plan is accepted. Callers cannot set it. */
  receivedAt: string;
  decomposition?: Decomposition;
}

export interface TaskDecision {
  id: string;
  taskId: string;
  from: TaskPhase;
  to: TaskPhase;
  commanderId: string;
  at: string;
  authority: string;
  statement: string;
  accepted: true;
}

export interface TaskOdin {
  ref?: string;
  pushedAt?: string;
  lastStatus?: string;
  lastStatusAt?: string;
}

export interface Task {
  id: string;
  planId: string;
  lineId: string;
  summary: string;
  assetClass: AssetClass;
  assignee: string;
  effect: TaskEffect;
  instruction: string;
  constraints: string[];
  phase: TaskPhase;
  decisions: TaskDecision[];
  odin?: TaskOdin;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionRequest {
  to: unknown;
  commanderId: unknown;
  authority: unknown;
  statement: unknown;
  at?: unknown;
  id?: unknown;
}

export interface DecomposeRequest {
  commanderId: unknown;
  authority: unknown;
  statement: unknown;
  at?: unknown;
  id?: unknown;
}

/** Phases a task may be in when ODIN is allowed to see it as an order. */
export const ISSUABLE_PHASES = ["released", "acknowledged", "reported", "closed"] as const;
export type IssuablePhase = (typeof ISSUABLE_PHASES)[number];
