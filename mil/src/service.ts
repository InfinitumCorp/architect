import { randomUUID } from "node:crypto";
import { appendAudit, verifyChain, type Json } from "./audit.js";
import { assessDecision, isPhase } from "./gate.js";
import type { LedgerState } from "./ledger.js";
import { verifyLedger } from "./ledger.js";
import { isIssuable, toOdinOrder, toOdinStatus, type OdinClient, type OdinStatus, type OdinTaskOrder } from "./odin.js";
import { requireRole, type Roster } from "./roster.js";
import { planSeal, readIncomingPlan, taskId } from "./schema.js";
import { Ledger } from "./store.js";
import { ASSET_CLASSES, type ApprovedPlan, type Task } from "./types.js";
import { CommittedRefusal, exactKeys, MilError, requireCommanderId, requireId, requireObject, requireString, requireTime } from "./validate.js";

export interface MilOptions {
  now?: () => string;
  ids?: () => string;
}

function defaultId(): string {
  return `id.${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function takenIds(state: LedgerState): Set<string> {
  const ids = new Set<string>();
  for (const plan of state.plans) if (plan.decomposition) ids.add(plan.decomposition.id);
  for (const task of state.tasks) for (const decision of task.decisions) ids.add(decision.id);
  return ids;
}

function allocId(state: LedgerState, requested: unknown, fallback: () => string): string {
  const id = requested === undefined ? requireId(fallback(), "id") : requireId(requested, "id");
  if (takenIds(state).has(id)) throw new MilError(`id ${id} is already used`);
  return id;
}

function refuse(state: LedgerState, kind: string, at: string, extra: { [key: string]: Json }, error: unknown): never {
  if (error instanceof CommittedRefusal) throw error;
  if (error instanceof MilError && (error.code === "rejected" || error.code === "conflict")) {
    appendAudit(state.audit, { kind, at, payload: { ...extra, reason: error.message.slice(0, 500) } });
    throw new CommittedRefusal(error.message, error.code);
  }
  throw error;
}

function stampOf(request: { at?: unknown; id?: unknown }, state: LedgerState, now: string, ids: () => string): { id: string; at: string } {
  return {
    id: allocId(state, request.id, ids),
    at: request.at === undefined ? now : requireTime(request.at, "at"),
  };
}

/**
 * Turns an approved plan into tasks for people, aircraft and systems.
 * Every transition is a commander decision. There is no path around the gate.
 */
export class ArchitectMil {
  constructor(
    private readonly ledger: Ledger,
    private readonly roster: Roster,
    private readonly options: MilOptions = {},
  ) {}

  static async open(dir: string, roster: Roster, options?: MilOptions): Promise<ArchitectMil> {
    return new ArchitectMil(await Ledger.open(dir), roster, options);
  }

  private now(): string {
    const clock = this.options.now ?? (() => new Date().toISOString());
    return requireTime(clock(), "at");
  }

  private ids(): string {
    return (this.options.ids ?? defaultId)();
  }

  acceptPlan(input: unknown): Promise<ApprovedPlan> {
    return this.ledger.exclusive(async (state) => {
      const at = this.now();
      try {
        const plan = readIncomingPlan(input, at);
        requireCommanderId(plan.approval.commanderId, "approval.commanderId");
        requireRole(this.roster, plan.approval.commanderId, "approve");
        const existing = state.plans.find((item) => item.id === plan.id);
        if (existing) {
          if (planSeal(existing) !== planSeal(plan)) {
            throw new MilError(`plan ${plan.id} already exists with different contents`, "conflict");
          }
          return existing;
        }
        state.plans.push(plan);
        appendAudit(state.audit, {
          kind: "plan.accepted",
          at: plan.receivedAt,
          payload: { planId: plan.id, commanderId: plan.approval.commanderId, contentHash: planSeal(plan) },
        });
        return plan;
      } catch (error) {
        refuse(state, "plan.rejected", at, {}, error);
      }
    });
  }

  decompose(planId: string, request: unknown): Promise<Task[]> {
    return this.ledger.exclusive(async (state) => {
      const at = this.now();
      const index = state.plans.findIndex((plan) => plan.id === planId);
      if (index < 0) throw new MilError(`plan ${planId} not found`, "not_found");
      try {
        const plan = state.plans[index]!;
        if (plan.decomposition) throw new MilError(`plan ${planId} is already decomposed`);
        const body = requireObject(request, "request");
        exactKeys(body, ["commanderId", "authority", "statement", "at", "id"], "request");
        const commanderId = requireCommanderId(body.commanderId);
        requireRole(this.roster, commanderId, "approve");
        const authority = requireString(body.authority, "authority", 200);
        const statement = requireString(body.statement, "statement", 4000);
        const stamp = stampOf(body, state, at, () => this.ids());
        const tasks: Task[] = plan.lines.map((line) => ({
          id: taskId(plan.id, line.id),
          planId: plan.id,
          lineId: line.id,
          summary: line.summary,
          assetClass: line.assetClass,
          assignee: line.assignee,
          effect: line.effect,
          instruction: line.instruction,
          constraints: [...plan.constraints],
          phase: "drafted",
          decisions: [],
          createdAt: stamp.at,
          updatedAt: stamp.at,
        }));
        if (new Set(tasks.map((task) => task.id)).size !== tasks.length) throw new MilError("task ids collide");
        state.plans[index] = {
          ...plan,
          decomposition: {
            id: stamp.id,
            commanderId,
            at: stamp.at,
            authority,
            statement,
            taskIds: tasks.map((task) => task.id),
          },
        };
        state.tasks.push(...tasks);
        appendAudit(state.audit, {
          kind: "plan.decomposed",
          at: stamp.at,
          payload: {
            planId: plan.id,
            decisionId: stamp.id,
            commanderId,
            authority,
            statement,
            taskIds: tasks.map((task) => task.id),
          },
        });
        return tasks;
      } catch (error) {
        refuse(state, "plan.decompose.rejected", at, { planId }, error);
      }
    });
  }

  decide(taskId: string, request: unknown): Promise<Task> {
    return this.ledger.exclusive(async (state) => {
      const at = this.now();
      const index = state.tasks.findIndex((task) => task.id === taskId);
      if (index < 0) throw new MilError(`task ${taskId} not found`, "not_found");
      try {
        const body = requireObject(request, "request");
        exactKeys(body, ["to", "commanderId", "authority", "statement", "at", "id"], "request");
        const fields = {
          to: body.to,
          commanderId: body.commanderId,
          authority: body.authority,
          statement: body.statement,
          at: body.at,
          id: body.id,
        };
        const stamp = stampOf(fields, state, at, () => this.ids());
        const next = assessDecision(state.tasks[index]!, this.roster, fields, stamp);
        const decision = next.decisions[next.decisions.length - 1]!;
        state.tasks[index] = next;
        appendAudit(state.audit, {
          kind: "task.decision.accepted",
          at: decision.at,
          payload: {
            decisionId: decision.id,
            taskId: next.id,
            from: decision.from,
            to: decision.to,
            commanderId: decision.commanderId,
            authority: decision.authority,
            statement: decision.statement,
          },
        });
        return next;
      } catch (error) {
        const raw = request !== null && typeof request === "object" ? (request as Record<string, unknown>) : {};
        const to = isPhase(raw.to) ? raw.to : "invalid";
        const commanderId = typeof raw.commanderId === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(raw.commanderId)
          ? raw.commanderId
          : "invalid";
        refuse(state, "task.decision.rejected", at, { taskId, to, commanderId }, error);
      }
    });
  }

  /**
   * Record a field report from ODIN. The task phase does not change.
   * A commander still has to accept the report as its own step.
   */
  noteReport(taskId: string, status: unknown, at?: unknown): Promise<Task> {
    return this.ledger.exclusive(async (state) => {
      const now = this.now();
      const index = state.tasks.findIndex((task) => task.id === taskId);
      if (index < 0) throw new MilError(`task ${taskId} not found`, "not_found");
      try {
        const task = state.tasks[index]!;
        if (!task.decisions.some((decision) => decision.to === "released")) {
          throw new MilError("a report can be noted only after the task has been released");
        }
        const text = requireString(status, "status", 500);
        const when = at === undefined ? now : requireTime(at, "at");
        const next: Task = { ...task, odin: { ...task.odin, lastStatus: text, lastStatusAt: when }, updatedAt: when };
        state.tasks[index] = next;
        appendAudit(state.audit, { kind: "odin.report.noted", at: when, payload: { taskId, status: text } });
        return next;
      } catch (error) {
        refuse(state, "odin.report.rejected", now, { taskId }, error);
      }
    });
  }

  pushOrder(taskId: string, client: OdinClient): Promise<OdinTaskOrder> {
    return this.ledger.exclusive(async (state) => {
      const now = this.now();
      const index = state.tasks.findIndex((task) => task.id === taskId);
      if (index < 0) throw new MilError(`task ${taskId} not found`, "not_found");
      const task = state.tasks[index]!;
      let order: OdinTaskOrder;
      try {
        order = toOdinOrder(task);
      } catch (error) {
        refuse(state, "odin.order.rejected", now, { taskId }, error);
      }
      if (task.odin?.ref) return order;
      let odinRef: string;
      try {
        const sent = await client.pushOrder(order);
        odinRef = requireId(sent.odinRef, "odinRef");
      } catch (error) {
        const reason = error instanceof MilError ? error : new MilError("ODIN did not accept the order");
        refuse(state, "odin.order.rejected", now, { taskId }, reason.code === "unavailable" ? new MilError(reason.message) : reason);
      }
      const when = this.now();
      state.tasks[index] = { ...task, odin: { ...task.odin, ref: odinRef, pushedAt: when }, updatedAt: when };
      appendAudit(state.audit, {
        kind: "odin.order.pushed",
        at: when,
        payload: { taskId, odinRef, commanderId: order.releasedBy },
      });
      return order;
    });
  }

  syncStatus(taskId: string, client: OdinClient): Promise<OdinStatus> {
    return this.ledger.exclusive(async (state) => {
      const now = this.now();
      const index = state.tasks.findIndex((task) => task.id === taskId);
      if (index < 0) throw new MilError(`task ${taskId} not found`, "not_found");
      let status: OdinStatus;
      try {
        status = toOdinStatus(state.tasks[index]!);
        await client.pushStatus(status);
      } catch (error) {
        const reason = error instanceof MilError ? error : new MilError("ODIN did not accept the status");
        refuse(state, "odin.sync.rejected", now, { taskId }, reason.code === "unavailable" ? new MilError(reason.message) : reason);
      }
      appendAudit(state.audit, {
        kind: "odin.status.pushed",
        at: now,
        payload: { taskId, phase: status.phase },
      });
      return status;
    });
  }

  listPlans(): Promise<ApprovedPlan[]> {
    return this.ledger.read((state) => state.plans);
  }

  getPlan(id: string): Promise<ApprovedPlan> {
    return this.ledger.read((state) => {
      const plan = state.plans.find((item) => item.id === id);
      if (!plan) throw new MilError(`plan ${id} not found`, "not_found");
      return plan;
    });
  }

  listTasks(filter: { phase?: string; assetClass?: string } = {}): Promise<Task[]> {
    return this.ledger.read((state) => {
      if (filter.phase !== undefined && !isPhase(filter.phase)) throw new MilError("phase is not recognised");
      if (
        filter.assetClass !== undefined &&
        !(ASSET_CLASSES as readonly string[]).includes(filter.assetClass)
      ) {
        throw new MilError("asset class is not recognised");
      }
      return state.tasks.filter((task) => {
        if (filter.phase && task.phase !== filter.phase) return false;
        if (filter.assetClass && task.assetClass !== filter.assetClass) return false;
        return true;
      });
    });
  }

  getTask(id: string): Promise<Task> {
    return this.ledger.read((state) => {
      const task = state.tasks.find((item) => item.id === id);
      if (!task) throw new MilError(`task ${id} not found`, "not_found");
      return task;
    });
  }

  /** Tasks a commander has released and not revoked. This is the only list ODIN is given. */
  orders(): Promise<Task[]> {
    return this.ledger.read((state) => state.tasks.filter((task) => isIssuable(task.phase)));
  }

  verify(): Promise<{ ok: true; length: number }> {
    return this.ledger.read((state) => {
      const chain = verifyChain(state.audit);
      const ledger = verifyLedger(state);
      if (!chain.ok) throw new MilError(`audit ${chain.reason} at ${chain.index}`);
      if (!ledger.ok) throw new MilError(ledger.reason);
      return { ok: true, length: chain.length };
    });
  }
}
