/**
 * :\ARCHITECT\ MIL — ODIN Decide layer.
 * Copyright Infinitum. Licensed under the Apache License, Version 2.0.
 *
 * Public surface for an accredited host. The commercial Architect package
 * does not import this module.
 */

export { ArchitectMil, type MilOptions } from "./service.js";
export { Ledger } from "./store.js";
export { createMilServer, type MilServerOptions } from "./server.js";
export { parseRoster, requireRole, type Commander, type Roster } from "./roster.js";
export {
  HttpOdinClient,
  assertOdinBaseUrl,
  readOdinEnvelope,
  toOdinOrder,
  toOdinStatus,
  isIssuable,
  type OdinClient,
  type OdinStatus,
  type OdinTaskOrder,
} from "./odin.js";
export { MilError } from "./validate.js";
export { verifyChain, GENESIS } from "./audit.js";
export { verifyLedger } from "./ledger.js";
export { assessDecision, isLegalTransition, roleFor } from "./gate.js";
export {
  ASSET_CLASSES,
  COMMANDER_ROLES,
  ISSUABLE_PHASES,
  TASK_EFFECTS,
  TASK_PHASES,
  type ApprovedPlan,
  type AssetClass,
  type CommanderRole,
  type DecisionRequest,
  type PlanLine,
  type Task,
  type TaskDecision,
  type TaskEffect,
  type TaskPhase,
} from "./types.js";
