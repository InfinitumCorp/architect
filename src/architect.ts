import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import path from "node:path";
import type { Brain, ContentBlockParam, MessageParam, ToolDef, ToolResultBlockParam } from "./brain.js";
import { EffortBrain } from "./brain.js";
import { commentsMessage, followUpGoal, hostRefusal, knowledgePrompt, planReview, relatedKnowledge, validTarget } from "./agentic.js";
import { GUEST_PERMISSIONS, isGuestOwner } from "./guest-access.js";
import { EcosystemInstrument } from "./instruments/ecosystem.js";
import { ToolInputError, validateInput, type Instrument, type ToolContext, type ToolSpec } from "./instruments/types.js";
import { GeoHook } from "./geo/hook.js";
import { HrvstCollector, noteOfRun, placeOfRun } from "./hrvst/index.js";
import { MemoryStore } from "./memory.js";
import type { UserRulesStore } from "./user-rules.js";
import { AgentSkillStore } from "./agent-skills.js";
import { ActivityLog } from "./activity.js";
import { RoutineStore } from "./routines.js";
import { BotStore } from "./bots.js";
import { ConnectionStore } from "./connections.js";
import { RouterBrain } from "./brains/router.js";
import { annotateDecision, gate, newId, now, truncate } from "./policy.js";
import { AtRest } from "./crypto/atrest.js";
import { composePrompt, composeSystem, interpolate, performSystem, verifySystem } from "./prompts.js";
import { RunStore, type RunStoreLike } from "./store.js";
import { withFileLock } from "./fs-safe.js";
import { ReceiptLedger } from "./receipts.js";
import { addUsage, emptyUsage, estimateCost, type TurnUsage } from "./usage.js";
import {
  PERMISSIONS,
  type ActionRecord,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type Autonomy,
  type Evidence,
  type Permission,
  type ReviewPolicy,
  type Risk,
  type Run,
  type RunComment,
  type RunEvent,
  type Score,
  type ScoreStep,
  type Signal,
  type Verdict,
  withImplied,
} from "./types.js";

/** The model choice for Think mode: the strong tier at maximum reasoning effort. */
export const THINK = "think";

export interface ArchitectOptions {
  brain: Brain;
  instruments: Instrument[];
  /** The always-on [HRVST] collector. When set, every finished run is observed (privacy-filtered). */
  hrvst?: HrvstCollector;
  /** Persistent SCALVS agent memory (shared user facts + per-agent facts), recalled into runs. */
  memory?: MemoryStore;
  /** Reusable SCALVS skills: named instructions invoked with a slash command in a task. */
  skills?: AgentSkillStore;
  /** Activity / audit trail: a record of runs started and memory/skill changes. */
  activity?: ActivityLog;
  /** Routines: saved tasks an agent runs on an interval or on demand. */
  routines?: RoutineStore;
  /** Bots: named SCALVS teammates (a role + a job + optional model/instructions). */
  bots?: BotStore;
  /** Connections: the app/MCP/site references a person's bots may use (no secrets). */
  connections?: ConnectionStore;
  /** User rules: one person's standing instructions for every run and edit (Cursor User Rules / Grok custom instructions). */
  userRules?: UserRulesStore;
  /** Where runs, events and evidence are stored. */
  dataDir?: string;
  /** Storage to use instead of files under dataDir (the Worker passes a Supabase store). */
  store?: RunStoreLike;
  /** Upper bound on what any Score may be granted. Defaults to everything except standing.irreversible. */
  permissionCeiling?: Permission[];
  /** Decides approvals interactively (CLI). Without one, approvals wait for `decide()` (server / web app). */
  approvalHandler?: ApprovalHandler;
  approvalTimeoutMs?: number;
  maxTurnsPerStep?: number;
}

export interface ComposeOptions {
  inputs?: Record<string, string>;
  startUrl?: string;
  /** Narrow the permissions for this Score further than the account ceiling. */
  permissions?: Permission[];
  trigger?: Signal;
  /** Hosts the run may or may never reach (set by the person). */
  hosts?: Score["hosts"];
  /** Use verified earlier runs of similar goals when composing. Default true. */
  knowledge?: boolean;
}

export interface PerformOptions extends ComposeOptions {
  autonomy?: Autonomy;
  /** Spending limit for the run, in USD. */
  budgetUsd?: number;
  /** Saved Score or schedule name that started the run. */
  source?: string;
  /** The Cumulus://ID of the person starting the run (keys their [HRVST] observations). */
  owner?: string;
  /** Whether the composed plan waits for a person's review. Default: always_proceed (callers opt in). */
  review?: ReviewPolicy;
  /** The earlier run this one continues (a follow-up in the same session). */
  parentRunId?: string;
  /** The model to use: "auto" (default), a tier ("fast", "balanced", "strong") or a model id from models(). */
  model?: string;
  /** Images the person attached (screenshots, mockups). The performer sees them in the first step. */
  images?: ImageAttachment[];
}

export interface ImageAttachment {
  mediaType: string;
  /** Base64 without a data: prefix. */
  base64: string;
}

export const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
/** Per image, in base64 characters (about 3.75 MB of image). */
export const MAX_IMAGE_BASE64 = 5_000_000;
export const MAX_IMAGES = 4;

interface ControlTool {
  def: ToolDef;
  terminal: boolean;
}

/**
 * The later steps a finished step may mark done: pending, after it in the plan, and without a
 * checkpoint (a person must still see those begin). Unknown or earlier ids are ignored.
 */
export function coverable(run: Run, stepId: string, covers: string[] | undefined): ScoreStep[] {
  if (!covers?.length) return [];
  const at = run.score.steps.findIndex((s) => s.id === stepId);
  const wanted = new Set(covers);
  return run.score.steps
    .slice(at + 1)
    .filter((s) => wanted.has(s.id) && !s.checkpoint && run.steps.find((x) => x.id === s.id)?.status === "pending");
}

const RUN_TOOL = "workspace_run";

/**
 * Commands the performer ran successfully in this run (latest 20), which the verifier may repeat.
 * Never an irreversible one: approving `npm publish` once is not approval to publish again.
 */
export function repeatableCommands(run: Run): Set<string> {
  const out = new Set<string>();
  for (const a of run.actions) {
    if (a.tool !== RUN_TOOL || a.stepId === "verify" || a.outcome !== "executed" || a.risk === "irreversible") continue;
    const c = String((a.input as { command?: unknown }).command ?? "").trim();
    if (c) out.add(c);
  }
  return new Set([...out].slice(-20));
}

const CONTROL_TOOLS: Record<string, ControlTool> = {
  step_complete: {
    terminal: true,
    def: {
      name: "step_complete",
      description: "The step's end state is reached. Summarize what was done, results, and any assumptions you made.",
      input_schema: {
        type: "object",
        properties: {
          summary: { type: "string" },
          covers: {
            type: "array",
            items: { type: "string" },
            description:
              "Ids of later steps (e.g. [\"s3\", \"s4\"]) whose whole end state this step already reached and checked with tools. They are marked done without another turn; the verifier still checks the result. Leave it out when in doubt.",
          },
        },
        required: ["summary"],
      },
    },
  },
  step_failed: {
    terminal: true,
    def: {
      name: "step_failed",
      description: "The step cannot be completed. Explain why and what was tried.",
      input_schema: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] },
    },
  },
  request_handoff: {
    terminal: true,
    def: {
      name: "request_handoff",
      description:
        "Stop and package the run for a person: needed for sign-in, CAPTCHAs, payment or credential entry, or a decision only a person can make.",
      input_schema: {
        type: "object",
        properties: { reason: { type: "string" }, instructions_for_person: { type: "string" } },
        required: ["reason", "instructions_for_person"],
      },
    },
  },
  record_evidence: {
    terminal: false,
    def: {
      name: "record_evidence",
      description: "Record a fact you observed (a price, a confirmation number, a test result) as evidence for verification.",
      input_schema: {
        type: "object",
        properties: { label: { type: "string" }, content: { type: "string" } },
        required: ["label", "content"],
      },
    },
  },
  submit_verdict: {
    terminal: true,
    def: {
      name: "submit_verdict",
      description: "Submit the verification verdict, one entry per success criterion.",
      input_schema: {
        type: "object",
        properties: {
          passed: { type: "boolean" },
          summary: { type: "string" },
          criteria: {
            type: "array",
            items: {
              type: "object",
              properties: { criterion: { type: "string" }, met: { type: "boolean" }, evidence: { type: "string" } },
              required: ["criterion", "met", "evidence"],
            },
          },
        },
        required: ["passed", "summary", "criteria"],
      },
    },
  },
};

class RunCancelled extends Error {}
class BudgetExceeded extends Error {}

/**
 * :\ARCHITECT\ — Compose a Score, Perform it with Instruments, Verify the outcome.
 * Emits "event" with every RunEvent; the same events are persisted for the web app.
 */
export class Architect extends EventEmitter {
  readonly store: RunStoreLike;
  readonly brain: Brain;
  /** The always-on [HRVST] collector, when configured. Every finished run is observed. */
  readonly hrvst?: HrvstCollector;
  /** Persistent SCALVS agent memory, when configured (shared user facts + per-agent facts). */
  readonly memory?: MemoryStore;
  /** Reusable SCALVS skills, when configured (slash-command instructions). */
  readonly skills?: AgentSkillStore;
  /** Activity / audit trail, when configured. */
  readonly activity?: ActivityLog;
  /** Routines, when configured (scheduled / on-demand saved tasks). */
  readonly routines?: RoutineStore;
  /** Bots, when configured (named SCALVS teammates). */
  readonly bots?: BotStore;
  /** Connections, when configured (app/MCP/site references for bots). */
  readonly connections?: ConnectionStore;
  /** User rules, when configured. */
  readonly userRules?: UserRulesStore;
  /** Runs already observed, so a terminal status seen twice is not collected twice. */
  private observed = new Set<string>();
  private instruments: Instrument[];
  private toolIndex = new Map<string, { instrument: Instrument; spec: ToolSpec }>();
  private ceiling: Permission[];
  private guestPermissions: readonly Permission[] = GUEST_PERMISSIONS;
  /** What a run may use: its plan's permissions and the ones they imply, within the ceiling. */
  private granted(run: Run): Permission[] {
    const ceiling = this.ceilingFor(run.owner);
    return withImplied(run.score.permissions).filter((p) => ceiling.includes(p));
  }
  /** A host where a permission is not safe for guests takes it away from every guest run. */
  denyGuests(permission: Permission): void {
    this.guestPermissions = this.guestPermissions.filter((p) => p !== permission);
  }
  /** The account ceiling; a signed-out guest gets only the part that needs none of the owner's credentials. */
  private ceilingFor(owner: string | undefined): Permission[] {
    return isGuestOwner(owner) ? this.ceiling.filter((p) => this.guestPermissions.includes(p)) : this.ceiling;
  }
  private pending = new Map<string, { req: ApprovalRequest; resolve: (d: ApprovalDecision) => void }>();
  private cancelled = new Set<string>();
  private active = new Set<string>();
  /** The in-memory run of each performing run, so comments reach the performer straight away. */
  private live = new Map<string, Run>();
  /** Proof Receipts™: the local tamper-evident chain of verified outcomes (lazily opened). */
  receipts?: ReceiptLedger;
  private geo: GeoHook;

  constructor(private opts: ArchitectOptions) {
    super();
    this.brain = opts.brain;
    this.hrvst = opts.hrvst;
    this.memory = opts.memory;
    this.skills = opts.skills;
    this.activity = opts.activity;
    this.routines = opts.routines;
    this.bots = opts.bots;
    this.connections = opts.connections;
    this.userRules = opts.userRules;
    this.instruments = opts.instruments;
    this.store = opts.store ?? new RunStore(path.resolve(opts.dataDir ?? ".architect"), new AtRest());
    this.ceiling = opts.permissionCeiling ?? PERMISSIONS.filter((p) => p !== "standing.irreversible");
    const settingsFile = path.isAbsolute(this.store.root) ? path.join(this.store.root, "settings.json") : undefined;
    this.geo = new GeoHook({ settingsFile });
    for (const instrument of opts.instruments) {
      for (const spec of instrument.tools) this.toolIndex.set(spec.name, { instrument, spec });
    }
  }

  /** Saved geo-routing preference. False when the switch has never been turned on. */
  get geoRouting(): boolean {
    return this.geo.savedRouting;
  }

  /** Effective switch: INFINITUM_GEO_ENABLED overrides the saved preference. Default off. */
  get geoRoutingEffective(): boolean {
    return this.geo.enabled();
  }

  setGeoRouting(on: boolean): Promise<void> {
    return this.geo.setRouting(on);
  }

  get pendingApprovals(): ApprovalRequest[] {
    return [...this.pending.values()].map((p) => p.req);
  }

  isActive(runId: string) {
    return this.active.has(runId);
  }

  // ───────────────────────────── Compose ─────────────────────────────

  async compose(goal: string, opts: ComposeOptions = {}): Promise<Score> {
    return (await this.composeWithUsage(goal, opts)).score;
  }

  /** The shared project folder of the workspace instrument, when there is one (local and desktop). */
  get workspaceRoot(): string | undefined {
    const ws = this.instruments.find((i) => i.name === "workspace") as { root?: unknown } | undefined;
    return typeof ws?.root === "string" ? ws.root : undefined;
  }

  /** The models a person can pick for a run. A single configured model offers just that one. */
  models(): { default: string; options: Array<{ id: string; label: string; tier?: string }> } {
    const think = { id: THINK, label: "Think" };
    if (this.brain instanceof RouterBrain) {
      const options = this.brain.choices();
      // After Auto and the tiers, before single models.
      const at = options.findIndex((o, i) => i > 0 && !["fast", "balanced", "strong"].includes(o.id));
      options.splice(at < 0 ? options.length : at, 0, think);
      return { default: "auto", options };
    }
    return { default: "auto", options: [{ id: "auto", label: this.brain.model }, think] };
  }

  /** The brain for a person's model choice ("auto" or absent: automatic routing). Throws on an unknown choice. */
  private brainFor(choice?: string): Brain {
    if (!choice || choice === "auto") return this.brain;
    // Think mode (Grok's Think): the strongest tier, asked for the most reasoning on every turn.
    if (choice === THINK) return new EffortBrain(this.brain instanceof RouterBrain ? this.brain.pinned("strong") : this.brain, "max");
    if (this.brain instanceof RouterBrain) return this.brain.pinned(choice);
    if (choice === this.brain.model) return this.brain;
    throw new Error(`unknown model "${choice}"`);
  }

  /** Public brain picker for the coding IDE (inline edit, composer). "auto" routes; a model id pins. */
  pickBrain(choice?: string): Brain {
    return this.brainFor(choice);
  }

  /**
   * The brain for a code edit. A person's explicit model choice is honoured; otherwise code generation
   * runs at the strong tier (like planning and verification), since weak models make the most expensive
   * mistakes when writing code and often ignore the write_file tool.
   */
  codeBrain(choice?: string): Brain {
    if (choice && choice !== "auto") return this.brainFor(choice);
    if (this.brain instanceof RouterBrain) return this.brain.pinned("strong");
    return this.brain;
  }

  /** Rough cost range for performing a Score with the current model. */
  estimate(score: Score) {
    return estimateCost(score, this.brain.model);
  }

  private async composeWithUsage(
    goal: string,
    opts: ComposeOptions & { model?: string; images?: ImageAttachment[]; owner?: string },
  ): Promise<{ score: Score; usage?: TurnUsage; model?: string }> {
    const account = this.ceilingFor(opts.owner);
    const ceiling = opts.permissions ? account.filter((p) => opts.permissions!.includes(p)) : account;
    // Rule files and earlier runs belong to the owner (and to other people): a guest's plan sees neither.
    const guest = isGuestOwner(opts.owner);
    let prompt = composePrompt(goal, opts.inputs ?? {}, opts.startUrl);
    if (opts.images?.length) {
      prompt += `\n\nThe person attached ${opts.images.length} image(s) (screenshots, designs or diagrams). The performer sees them at the start of the first step, so make the first step study them.`;
    }
    const rules = guest ? "" : await this.projectContext();
    if (rules) prompt += `\n\nProject rules (standing instructions from the project's rule files):\n${rules}`;
    if (!guest && opts.knowledge !== false) {
      const known = await this.knowledge(goal).catch(() => []);
      if (known.length) prompt += `

${knowledgePrompt(known)}`;
    }
    const { draft, usage, model } = await this.brainFor(opts.model).compose(composeSystem(this.instruments, ceiling), prompt);
    const known = new Set(this.instruments.map((i) => i.name));
    const score: Score = {
      id: newId("score"),
      goal,
      summary: draft.summary,
      inputs: opts.inputs ?? {},
      // The model proposes; the account's ceiling disposes.
      permissions: withImplied(draft.permissions).filter((p) => ceiling.includes(p)),
      startUrl: opts.startUrl ?? draft.startUrl ?? undefined,
      steps: draft.steps.map((s, i) => ({
        id: `s${i + 1}`,
        title: s.title,
        instruction: s.instruction,
        instruments: stepInstruments(s.instruments, known),
        checkpoint: s.checkpoint,
      })),
      successCriteria: draft.successCriteria,
      hosts: opts.hosts,
      createdAt: now(),
    };
    return { score, usage, model };
  }

  createRun(
    score: Score,
    autonomy: Autonomy,
    extra: Partial<Pick<Run, "trigger" | "parentRunId" | "budgetUsd" | "source" | "review" | "owner">> = {},
  ): Run {
    const t = now();
    return {
      id: newId("run"),
      score,
      autonomy,
      status: "composed",
      steps: score.steps.map((s) => ({ id: s.id, status: "pending", attempts: 0 })),
      actions: [],
      evidence: [],
      usage: emptyUsage(),
      createdAt: t,
      updatedAt: t,
      ...extra,
    };
  }

  /** Compose and perform in one go: intent in, outcome out. */
  async run(goal: string, opts: PerformOptions = {}): Promise<Run> {
    const run = await this.start(goal, opts);
    return this.perform(run);
  }

  /** Compose a Score and persist a run without performing it yet. */
  async start(goal: string, opts: PerformOptions = {}): Promise<Run> {
    const images = validImages(opts.images);
    this.brainFor(opts.model); // reject an unknown model before spending anything
    const { score, usage, model } = await this.composeWithUsage(goal, { ...opts, images });
    const run = this.createRun(score, opts.autonomy ?? "accompaniment", {
      trigger: opts.trigger,
      budgetUsd: opts.budgetUsd,
      source: opts.source,
      owner: opts.owner,
      review: opts.review ?? "always_proceed",
      parentRunId: opts.parentRunId,
      ...(opts.model && opts.model !== "auto" ? { model: opts.model } : {}),
    });
    if (images.length) {
      run.attachments = [];
      for (const [i, img] of images.entries()) {
        const file = `attachments/image-${i + 1}.${IMAGE_TYPES[img.mediaType]}`;
        await this.store.putFile(run.id, file, Buffer.from(img.base64, "base64"));
        run.attachments.push({ file, mediaType: img.mediaType });
      }
    }
    run.planReview = planReview(score, run.review!, run.autonomy);
    if (usage) addUsage(run.usage, usage, model ?? this.brain.model);
    await this.store.save(run);
    await this.emitEvent(run.id, "run.composed", { score, estimate: this.estimate(score), budgetUsd: run.budgetUsd });
    if (run.planReview.required) await this.emitEvent(run.id, "plan.review_requested", { reason: run.planReview.reason });
    return run;
  }

  /** A follow-up in the same session: a new run that carries the earlier run's outcome as context. */
  async followUp(parentRunId: string, text: string, opts: PerformOptions = {}): Promise<Run> {
    const parent = await this.store.load(parentRunId);
    // The session's limits carry over unless the caller sets new ones.
    const given = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as PerformOptions;
    return this.start(followUpGoal(text, parent), {
      budgetUsd: parent.budgetUsd,
      hosts: parent.score.hosts,
      owner: parent.owner,
      model: parent.model,
      ...given,
      parentRunId: parent.id,
    });
  }

  /** True when the plan is waiting for a person's review (perform it with approvePlan). */
  awaitingPlanReview(run: Run): boolean {
    return Boolean(run.planReview?.required && !run.planReview.approvedAt);
  }

  /** A person approved the plan: record it and perform the run. */
  async approvePlan(runId: string, by?: string): Promise<Run> {
    return withFileLock(`run:${runId}`, async () => {
      const run = await this.store.load(runId);
      if (run.status !== "composed") throw new Error(`run is ${run.status}`);
      run.planReview = { ...(run.planReview ?? { required: true, reason: "reviewed" }), approvedAt: now(), by };
      await this.persist(run);
      await this.emitEvent(run.id, "plan.approved", { by });
      return run;
    });
  }

  // ───────────────────────────── Comments & knowledge ─────────────────────────────

  /**
   * A person comments on an artifact (the plan, a step, evidence, the walkthrough). While the run
   * performs, the comment reaches the performer on its next turn without stopping the run.
   */
  async comment(runId: string, target: string, text: string, by?: string): Promise<RunComment> {
    // One at a time per run: two comments loading their own copies would each save over the other.
    return withFileLock(`run:${runId}`, async () => {
      const run = this.live.get(runId) ?? (await this.store.load(runId));
      const clean = text.trim().slice(0, 4_000);
      if (!clean) throw new Error("comment text is required");
      if (!validTarget(run, target)) throw new Error(`unknown comment target ${target}`);
      const c: RunComment = { id: newId("cmt"), target, text: clean, by, at: now() };
      (run.comments ??= []).push(c);
      await this.persist(run);
      await this.emitEvent(run.id, "comment", { ...c });
      return c;
    });
  }

  /** Rule files (AGENTS.md, CLAUDE.md, .cursorrules…) from the instruments that have them. */
  private async projectContext(instruments: Instrument[] = this.instruments, runId?: string): Promise<string> {
    const parts = await Promise.all(instruments.map((i) => i.rules?.(runId ? { runId } : undefined).catch(() => "") ?? ""));
    return parts.filter(Boolean).join("\n\n").slice(0, 16_000);
  }

  /** Verified earlier runs that resemble a goal. */
  async knowledge(goal: string) {
    return relatedKnowledge(goal, await this.store.list(100));
  }

  // ───────────────────────────── Perform ─────────────────────────────

  /** `onStarted` fires once the run is recorded as performing. */
  async perform(run: Run, onStarted?: () => void): Promise<Run> {
    if (this.active.has(run.id)) throw new Error(`run ${run.id} is already performing`);
    this.active.add(run.id);
    this.live.set(run.id, run);
    this.cancelled.delete(run.id);
    try {
      await this.setStatus(run, "performing");
      onStarted?.();
      for (const step of run.score.steps) {
        const state = run.steps.find((s) => s.id === step.id)!;
        if (state.status === "done" || state.status === "skipped") continue;

        if (step.checkpoint && run.autonomy === "accompaniment") {
          const decision = await this.requestApproval(run, {
            stepId: step.id,
            kind: "checkpoint",
            reason: `Checkpoint before "${step.title}": ${interpolate(step.instruction, run.score.inputs)}`,
          });
          if (!decision.approved) {
            state.status = "skipped";
            state.summary = `Checkpoint declined${decision.note ? `: ${decision.note}` : ""}`;
            await this.fail(run, `checkpoint before "${step.title}" was declined`);
            return run;
          }
        }

        state.status = "running";
        state.attempts += 1;
        await this.persist(run);
        await this.emitEvent(run.id, "step.started", { stepId: step.id, title: step.title });

        const outcome = await this.performStep(run, step);
        if (outcome.kind === "complete") {
          state.status = "done";
          state.summary = outcome.text;
          await this.emitEvent(run.id, "step.completed", { stepId: step.id, summary: outcome.text });
          for (const later of coverable(run, step.id, outcome.covers)) {
            const ls = run.steps.find((s) => s.id === later.id)!;
            ls.status = "done";
            ls.summary = `Done in step ${step.id} (${step.title}).`;
            await this.emitEvent(run.id, "step.completed", { stepId: later.id, summary: ls.summary, coveredBy: step.id });
          }
        } else if (outcome.kind === "handoff") {
          state.status = "failed";
          state.summary = `Handed off: ${outcome.text}`;
          await this.handoff(run, outcome.text, outcome.instructions);
          return run;
        } else {
          state.status = "failed";
          state.summary = outcome.text;
          await this.emitEvent(run.id, "step.failed", { stepId: step.id, reason: outcome.text });
          await this.fail(run, `step "${step.title}" failed: ${outcome.text}`);
          return run;
        }
        await this.persist(run);
      }

      if (run.autonomy === "rehearsal") {
        await this.setStatus(run, "rehearsed");
        return run;
      }
      await this.verify(run);
      return run;
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        await this.handoff(
          run,
          err.message,
          `Raise the limit and resume: architect recover ${run.id} --budget <usd>  (or POST /v1/runs/${run.id}/recover { "budgetUsd": … })`,
        );
      } else if (err instanceof RunCancelled) {
        await this.fail(run, "cancelled");
      } else {
        await this.fail(run, err instanceof Error ? err.message : String(err));
      }
      return run;
    } finally {
      this.active.delete(run.id);
      this.live.delete(run.id);
      await Promise.all(this.instruments.map((i) => i.endRun?.(run.id, run.status).catch(() => {})));
    }
  }

  private async performStep(
    run: Run,
    step: ScoreStep,
  ): Promise<{ kind: "complete" | "failed" | "handoff"; text: string; instructions?: string; covers?: string[] }> {
    const instruments = this.instruments.filter((i) => step.instruments.includes(i.name));
    const priorAttempt = run.actions.filter((a) => a.stepId === step.id);
    const intro: string[] = [
      `Perform step ${step.id}: ${step.title}`,
      interpolate(step.instruction, run.score.inputs),
    ];
    if (run.score.startUrl && step.id === run.score.steps[0]?.id) intro.push(`Start URL: ${run.score.startUrl}`);
    const rules = isGuestOwner(run.owner) ? "" : await this.projectContext(instruments, run.id);
    if (rules) intro.push(`Project rules (standing instructions from the project's rule files; follow them):\n${rules}`);
    if (instruments.some((i) => i.tools.some((t) => t.name === "workspace_edit"))) {
      intro.push(
        "Working on code: find things with workspace_glob and workspace_search, read a file before changing it, " +
          "change existing files with workspace_edit (small exact replacements) rather than rewriting them, " +
          "run the project's build and tests with workspace_run after changes, and review your changes with workspace_diff before step_complete.",
      );
    }
    if (instruments.some((i) => i.tools.some((t) => t.name === "repo_edit"))) {
      intro.push(
        "Working on a GitHub repository in the cloud: explore with repo_list, repo_search and repo_read, change files with repo_edit " +
          "(exact replacements) or repo_write, review everything with repo_diff, and finish with repo_open_pr when the goal asks for a pull request. " +
          "Your commits go to your own branch; the default branch is never changed directly.",
      );
    }
    if (priorAttempt.length) {
      intro.push(
        `This step was attempted before (Recover). Do not repeat work that already succeeded. Earlier actions:\n${priorAttempt
          .slice(-30)
          .map((a) => `- ${a.tool} ${JSON.stringify(a.input).slice(0, 160)} → ${a.outcome}: ${a.output.slice(0, 160)}`)
          .join("\n")}`,
      );
    }
    // The first step sees the images the person attached.
    let first: string | ContentBlockParam[] = intro.join("\n\n");
    if (run.attachments?.length && step.id === run.score.steps[0]?.id) {
      const blocks: ContentBlockParam[] = [{ type: "text", text: `${first}\n\nThe person attached these images:` }];
      for (const a of run.attachments) {
        const data = await this.store.getFile(run.id, a.file).catch(() => undefined);
        if (data) blocks.push({ type: "image", source: { type: "base64", media_type: a.mediaType as "image/png", data: Buffer.from(data).toString("base64") } });
      }
      first = blocks;
    }
    const result = await this.loop(run, step.id, performSystem(run, step, instruments), first, instruments, [
      "step_complete",
      "step_failed",
      "request_handoff",
      "record_evidence",
    ]);
    if (result.name === "step_complete") {
      const covers = Array.isArray(result.input.covers) ? result.input.covers.map(String) : undefined;
      return { kind: "complete", text: String(result.input.summary), ...(covers ? { covers } : {}) };
    }
    if (result.name === "request_handoff") {
      return { kind: "handoff", text: String(result.input.reason), instructions: String(result.input.instructions_for_person) };
    }
    return { kind: "failed", text: String(result.input.reason ?? "step failed") };
  }

  /**
   * The Observe–Think–Act loop shared by performing and verifying.
   * Returns when the model calls a terminal control tool.
   */
  private async loop(
    run: Run,
    stepId: string,
    system: string,
    firstMessage: string | ContentBlockParam[],
    instruments: Instrument[],
    controls: string[],
    readOnly = false,
  ): Promise<{ name: string; input: Record<string, unknown> }> {
    // Read-only (the verifier): read tools, plus repeating a command the performer already ran.
    const repeatable = readOnly ? repeatableCommands(run) : undefined;
    const specs = instruments
      .flatMap((i) => i.tools)
      .filter((t) => (readOnly ? t.risk === "read" || (t.name === RUN_TOOL && repeatable!.size > 0) : true))
      .filter((t) => this.granted(run).includes(t.permission));
    const tools: ToolDef[] = [
      ...specs.map(
        (s) =>
          ({
            name: s.name,
            description:
              s.name === RUN_TOOL && repeatable
                ? `Re-run, exactly as written, one of the commands the performer ran in this run, to see the current result. Others are refused:\n${[...repeatable].map((c) => `- ${c}`).join("\n")}`
                : s.description,
            input_schema: s.input_schema,
          }) as ToolDef,
      ),
      ...controls.map((c) => CONTROL_TOOLS[c]!.def),
    ];
    const allowed = new Set(tools.map((t) => t.name));
    const messages: MessageParam[] = [{ role: "user", content: firstMessage }];
    const maxTurns = this.opts.maxTurnsPerStep ?? 60;
    let nudges = 0;
    // Smaller models sometimes report a step done without touching anything. A step that has tools
    // must use at least one before step_complete is accepted (refused up to twice, then trusted).
    let actions = 0;
    let earlyFinishRefusals = 0;

    for (let turn = 0; turn < maxTurns; turn++) {
      if (this.cancelled.has(run.id)) throw new RunCancelled();
      run.usage ??= emptyUsage();
      if (run.budgetUsd !== undefined && run.usage.costUsd >= run.budgetUsd) {
        throw new BudgetExceeded(
          `Spending limit reached: $${run.usage.costUsd.toFixed(2)} spent of a $${run.budgetUsd.toFixed(2)} limit`,
        );
      }
      const fresh = (run.comments ?? []).filter((c) => !c.deliveredAt);
      if (fresh.length) {
        const last = messages[messages.length - 1]!;
        const blocks: ContentBlockParam[] = typeof last.content === "string" ? [{ type: "text", text: last.content }] : [...(last.content as ContentBlockParam[])];
        blocks.push({ type: "text", text: commentsMessage(fresh, run) });
        last.content = blocks;
        const at = now();
        for (const c of fresh) c.deliveredAt = at;
        void this.emitEvent(run.id, "comment.delivered", { ids: fresh.map((c) => c.id), stepId });
      }
      const res = await this.brainFor(run.model).turn({ system, messages, tools });
      if (res.usage) {
        addUsage(run.usage, res.usage, res.model ?? this.brain.model);
        void this.emitEvent(run.id, "usage", { ...run.usage, model: res.model ?? this.brain.model });
      }
      // Cancelled while the model was thinking: none of what it asked for runs.
      if (this.cancelled.has(run.id)) throw new RunCancelled();
      if (res.stop_reason === "refusal") throw new Error("the model declined to continue this step");
      // An empty reply (all tokens spent thinking) must not enter history: most APIs reject an empty
      // assistant message, which would fail every later call in this step.
      messages.push({
        role: "assistant",
        content: res.content.length ? (res.content as ContentBlockParam[]) : [{ type: "text", text: "(no output)" }],
      });

      for (const block of res.content) {
        if (block.type === "text" && block.text.trim()) {
          await this.emitEvent(run.id, "architect.note", { stepId, text: block.text });
        }
      }
      const uses = res.content.filter((b) => b.type === "tool_use");
      if (!uses.length) {
        if (res.stop_reason === "max_tokens") {
          messages.push({ role: "user", content: "Your last response was cut off. Continue, using tools." });
          continue;
        }
        if (++nudges > 3) return { name: "step_failed", input: { reason: "the performer stopped without finishing" } };
        messages.push({
          role: "user",
          content: `Keep going with tools. When finished, call ${controls.filter((c) => CONTROL_TOOLS[c]!.terminal).join(" or ")}.`,
        });
        continue;
      }

      let terminal: { name: string; input: Record<string, unknown> } | undefined;
      const results: ToolResultBlockParam[] = [];
      for (const use of uses) {
        const input = (use.input ?? {}) as Record<string, unknown>;
        const control = Object.hasOwn(CONTROL_TOOLS, use.name) ? CONTROL_TOOLS[use.name] : undefined;
        if (control && allowed.has(use.name)) {
          if (control.terminal) {
            if (use.name === "step_complete" && specs.length && actions === 0 && earlyFinishRefusals < 2) {
              earlyFinishRefusals++;
              results.push({
                type: "tool_result",
                tool_use_id: use.id,
                is_error: true,
                content:
                  "Not accepted: you have not used any tool in this step, so nothing has been done or observed yet. " +
                  "Use the tools to do the step and look at the real result, then call step_complete with what you saw.",
              });
              continue;
            }
            terminal ??= { name: use.name, input };
            results.push({ type: "tool_result", tool_use_id: use.id, content: "Recorded." });
          } else {
            this.addEvidence(run, stepId, { kind: "text", label: String(input.label), content: String(input.content) });
            results.push({ type: "tool_result", tool_use_id: use.id, content: "Evidence recorded." });
          }
          continue;
        }
        if (this.cancelled.has(run.id)) throw new RunCancelled();
        actions++;
        results.push(await this.act(run, stepId, use.id, use.name, input, allowed, repeatable));
      }
      await this.persist(run);
      if (terminal) return terminal;
      messages.push({ role: "user", content: results });
    }
    return { name: "step_failed", input: { reason: `no result after ${maxTurns} turns` } };
  }

  /** Validate, classify, gate, (maybe) approve, execute and record one instrument action. */
  private async act(
    run: Run,
    stepId: string,
    toolUseId: string,
    name: string,
    rawInput: Record<string, unknown>,
    allowed: Set<string>,
    repeatable?: Set<string>,
  ): Promise<ToolResultBlockParam> {
    const entry = this.toolIndex.get(name);
    const geoNote = this.geo.noteFor(rawInput);
    if (geoNote) void this.emitEvent(run.id, "architect.note", { stepId, text: geoNote });
    const record = (risk: Risk, outcome: ActionRecord["outcome"], output: string, approval?: ActionRecord["approval"]) => {
      const action: ActionRecord = {
        id: newId("act"),
        stepId,
        instrument: entry?.instrument.name ?? "unknown",
        tool: name,
        input: rawInput,
        risk,
        outcome,
        output: truncate(output, 2_000),
        approval,
        at: now(),
        ...(geoNote ? { geo: geoNote } : {}),
      };
      run.actions.push(action);
      void this.emitEvent(run.id, "action", { ...action });
    };
    const errorResult = (text: string): ToolResultBlockParam => ({
      type: "tool_result",
      tool_use_id: toolUseId,
      content: text,
      is_error: true,
    });

    if (!entry || !allowed.has(name)) {
      record("read", "blocked", "tool not available in this step");
      return errorResult(`Tool "${name}" is not available in this step.`);
    }
    let input: Record<string, unknown>;
    try {
      input = validateInput(entry.spec.input_schema, rawInput);
    } catch (err) {
      if (err instanceof ToolInputError) {
        record("read", "error", err.message);
        return errorResult(`Invalid input: ${err.message}`);
      }
      throw err;
    }
    const refused = hostRefusal(input, run.score.hosts);
    if (refused) {
      record("read", "blocked", refused);
      return errorResult(`Blocked: ${refused}. Do not try to reach it another way.`);
    }
    if (repeatable && name === RUN_TOOL) {
      const command = String(input.command ?? "").trim();
      if (!repeatable.has(command)) {
        record("read", "blocked", "not a command the performer ran");
        return errorResult(`Only these commands can be re-run here: ${[...repeatable].join(" | ")}`);
      }
    }
    // Repeating a command the run already performed is an observation, not a new change.
    const risk =
      repeatable && name === RUN_TOOL
        ? "read"
        : typeof entry.spec.risk === "function"
          ? await entry.spec.risk(input, { runId: run.id, owner: run.owner })
          : entry.spec.risk;
    const decision = annotateDecision(
      gate({ autonomy: run.autonomy, risk, required: entry.spec.permission, granted: this.granted(run) }),
      geoNote,
    );

    let approval: ActionRecord["approval"];
    if (decision.kind === "block") {
      record(risk, "blocked", decision.reason);
      return errorResult(`Blocked: ${decision.reason}.`);
    }
    if (decision.kind === "simulate") {
      record(risk, "simulated", decision.reason);
      return {
        type: "tool_result",
        tool_use_id: toolUseId,
        content: `[Rehearsal] Not executed — recorded as a draft. Continue as if it succeeded, and describe the expected effect in your summary.`,
      };
    }
    if (decision.kind === "approve") {
      const d = await this.requestApproval(run, { stepId, kind: "action", tool: name, input, risk, reason: decision.reason });
      approval = { approved: d.approved, by: d.by, note: d.note };
      if (!d.approved) {
        record(risk, "denied", d.note ?? "declined", approval);
        return errorResult(`A person declined this action${d.note ? `: ${d.note}` : ""}. Do not retry it; find another way or report the step as failed.`);
      }
    }

    try {
      const out = await entry.instrument.execute(name, input, this.toolContext(run, stepId));
      record(risk, out.isError ? "error" : "executed", out.text, approval);
      const wrapped = `<tool_output instrument="${entry.instrument.name}" trust="untrusted">\n${out.text}\n</tool_output>`;
      const content: ToolResultBlockParam["content"] = out.image
        ? [
            { type: "text", text: wrapped },
            { type: "image", source: { type: "base64", media_type: out.image.mediaType, data: out.image.base64 } },
          ]
        : wrapped;
      return { type: "tool_result", tool_use_id: toolUseId, content, is_error: out.isError || undefined };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record(risk, "error", message, approval);
      return errorResult(`Error: ${truncate(message, 2_000)}`);
    }
  }

  private toolContext(run: Run, stepId: string): ToolContext {
    return {
      runId: run.id,
      owner: run.owner,
      stepId,
      runDir: this.store.runDir(run.id),
      putFile: (rel, data) => this.store.putFile(run.id, rel, data),
      addEvidence: (e) => this.addEvidence(run, stepId, e),
    };
  }

  private addEvidence(run: Run, stepId: string, e: Omit<Evidence, "id" | "stepId" | "at">): Evidence {
    const ev: Evidence = { id: newId("ev"), stepId, at: now(), ...e };
    run.evidence.push(ev);
    void this.emitEvent(run.id, "evidence", { ...ev });
    return ev;
  }

  // ───────────────────────────── Verify ─────────────────────────────

  async verify(run: Run): Promise<Verdict> {
    await this.setStatus(run, "verifying");
    const instruments = this.instruments.filter((i) => run.score.steps.some((s) => s.instruments.includes(i.name)));
    const content: ContentBlockParam[] = [
      {
        type: "text",
        text: [
          "Success criteria:",
          ...run.score.successCriteria.map((c, i) => `${i + 1}. ${c}`),
          "",
          "What the performer reported:",
          ...run.steps.map((s) => `- ${s.id} [${s.status}] ${s.summary ?? ""}`),
          "",
          "Recorded evidence:",
          ...run.evidence
            .filter((e) => e.kind !== "screenshot")
            .slice(-40)
            .map((e) => `- (${e.kind}) ${e.label}: ${truncate(e.content ?? "", 400)}`),
        ].join("\n"),
      },
    ];
    const lastShot = [...run.evidence].reverse().find((e) => e.kind === "screenshot" && e.path);
    if (lastShot?.path) {
      try {
        const data = toBase64(await this.store.getFile(run.id, lastShot.path));
        content.push({ type: "text", text: `Last screenshot (${lastShot.label}, ${lastShot.content ?? ""}):` });
        content.push({ type: "image", source: { type: "base64", media_type: "image/png", data } });
      } catch {
        /* evidence file missing; verify from live state */
      }
    }
    const result = await this.loop(run, "verify", verifySystem(run), content, instruments, ["submit_verdict"], true);
    const input = result.input as { passed?: boolean; summary?: string; reason?: string; criteria?: Verdict["criteria"] };
    // The model's input is not schema-checked, and weak models send "false" as a string: only a real
    // yes counts, for the verdict and for every criterion.
    const yes = (v: unknown) => v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
    const criteria = (Array.isArray(input.criteria) ? input.criteria : []).map((c) => ({ ...c, met: yes(c?.met) }));
    const verdict: Verdict = {
      passed: result.name === "submit_verdict" && yes(input.passed) && criteria.every((c) => c.met),
      summary: String(input.summary ?? input.reason ?? "verification did not complete"),
      criteria,
      at: now(),
    };
    run.verdict = verdict;
    await this.emitEvent(run.id, "run.verified", { ...verdict });
    if (verdict.passed) {
      await this.attest(run);
      // Proof Receipts™: seal the verified outcome into the local hash chain, always,
      // chain or no chain. A receipt that fails to write never fails the run itself.
      try {
        this.receipts ??= new ReceiptLedger(this.store.root, new AtRest());
        const link = await this.receipts.append(run);
        await this.emitEvent(run.id, "run.receipted", { n: link.n, hash: link.hash, digest: link.digest });
      } catch (err) {
        await this.emitEvent(run.id, "run.receipt_failed", { error: err instanceof Error ? err.message : String(err) });
      }
    }
    await this.setStatus(run, verdict.passed ? "succeeded" : "failed");
    if (!verdict.passed) run.error = `verification failed: ${verdict.summary}`;
    await this.persist(run);
    return verdict;
  }

  /** Record a verified outcome on Firmament Network when it is connected. */
  private async attest(run: Run) {
    const eco = this.instruments.find((i): i is EcosystemInstrument => i instanceof EcosystemInstrument);
    if (!eco?.connected.includes("firmament")) return;
    const digest = createHash("sha256")
      .update(JSON.stringify({ score: run.score, verdict: run.verdict, evidence: run.evidence }))
      .digest("hex");
    try {
      const res = await eco.call("firmament", "attest", { runId: run.id, goal: run.score.goal, digest, verdict: run.verdict }, run.id);
      await this.emitEvent(run.id, "run.attested", { digest, status: res.status });
    } catch (err) {
      await this.emitEvent(run.id, "run.attest_failed", { error: String(err) });
    }
  }

  // ─────────────────────── Encore · Recover · Handoff ───────────────────────

  /** Rerun a Score with new inputs. */
  async encore(runId: string, inputs: Record<string, string>, autonomy?: Autonomy, budgetUsd?: number, permissions?: Permission[]): Promise<Run> {
    return this.perform(await this.prepareEncore(runId, inputs, autonomy, budgetUsd, permissions));
  }

  /** Prepare an Encore so HTTP clients receive its ID before performance begins. */
  async prepareEncore(runId: string, inputs: Record<string, string>, autonomy?: Autonomy, budgetUsd?: number, permissions?: Permission[]): Promise<Run> {
    const prev = await this.store.load(runId);
    // Like recover, a rerun must not be a way around reviewing the plan first.
    if (this.awaitingPlanReview(prev)) throw new Error(`run ${runId} is waiting for plan review`);
    const run = await this.prepare(prev.score, {
      owner: prev.owner,
      inputs,
      autonomy: autonomy ?? prev.autonomy,
      budgetUsd: budgetUsd ?? prev.budgetUsd,
      parentRunId: prev.id,
      permissions,
    });
    await this.emitEvent(run.id, "run.encore", { from: prev.id, inputs });
    return run;
  }

  /**
   * Turn an existing Score (saved, scheduled, or from the Score Marketplace) into a new run.
   * A Score from disk or another account is untrusted: its permissions are re-clamped to this
   * account's ceiling and its instruments to the ones installed here.
   */
  async prepare(
    base: Score,
    opts: { inputs?: Record<string, string>; autonomy?: Autonomy; budgetUsd?: number; parentRunId?: string; source?: string; owner?: string; permissions?: Permission[] } = {},
  ): Promise<Run> {
    const known = new Set(this.instruments.map((i) => i.name));
    // A limit given for this run narrows the ceiling; it can never widen what the Score asks for.
    const ceiling = opts.permissions ? this.ceiling.filter((p) => opts.permissions!.includes(p)) : this.ceiling;
    const score: Score = {
      ...base,
      id: newId("score"),
      inputs: { ...base.inputs, ...(opts.inputs ?? {}) },
      permissions: withImplied(base.permissions).filter((p) => ceiling.includes(p)),
      steps: base.steps.map((s) => ({ ...s, instruments: s.instruments.filter((n) => known.has(n)) })),
      createdAt: now(),
    };
    const run = this.createRun(score, opts.autonomy ?? "accompaniment", {
      parentRunId: opts.parentRunId,
      budgetUsd: opts.budgetUsd,
      source: opts.source,
      owner: opts.owner,
    });
    await this.store.save(run);
    await this.emitEvent(run.id, "run.composed", { score, estimate: this.estimate(score), budgetUsd: run.budgetUsd });
    return run;
  }

  /** Resume after a failed step without repeating completed work. */
  async recover(runId: string, opts: { budgetUsd?: number; onStarted?: () => void } = {}): Promise<Run> {
    const run = await this.store.load(runId);
    if (["succeeded", "rehearsed"].includes(run.status)) throw new Error(`run ${runId} already finished (${run.status})`);
    // Recover resumes work; it must not be a way around reviewing the plan first.
    if (this.awaitingPlanReview(run)) throw new Error(`run ${runId} is waiting for plan review`);
    run.usage ??= emptyUsage();
    if (opts.budgetUsd !== undefined) run.budgetUsd = opts.budgetUsd;
    for (const s of run.steps) if (s.status !== "done") s.status = "pending";
    run.error = undefined;
    run.verdict = undefined;
    await this.emitEvent(run.id, "run.recovering", {});
    return this.perform(run, opts.onStarted);
  }

  /** Package the run's state so a person can take over. */
  async handoff(run: Run, reason: string, instructions?: string): Promise<string> {
    const ctx = this.toolContext(run, "handoff");
    const artifacts: Record<string, string> = {};
    for (const i of this.instruments) Object.assign(artifacts, await i.handoff?.(ctx).catch(() => ({})));
    const next = run.score.steps.find((s) => run.steps.find((x) => x.id === s.id)?.status !== "done");
    const md = [
      `# Handoff — ${run.score.goal}`,
      "",
      `Run: ${run.id}  ·  Autonomy: ${run.autonomy}  ·  ${now()}`,
      "",
      `## Why Architect stopped`,
      reason,
      instructions ? `\n## What you need to do\n${instructions}` : "",
      "",
      "## Progress",
      ...run.score.steps.map((s) => {
        const st = run.steps.find((x) => x.id === s.id)!;
        return `- [${st.status === "done" ? "x" : " "}] ${s.title}${st.summary ? ` — ${st.summary}` : ""}`;
      }),
      next ? `\n## Next step\n${next.title}: ${interpolate(next.instruction, run.score.inputs)}` : "",
      "",
      "## Artifacts",
      ...Object.entries(artifacts).map(([k, v]) => `- ${k}: ${v}`),
      "",
      `When you are done, resume with: \`architect recover ${run.id}\``,
    ].join("\n");
    await this.store.putFile(run.id, "handoff/HANDOFF.md", md);
    await this.emitEvent(run.id, "run.handed_off", { reason, instructions, artifacts });
    await this.setStatus(run, "handed_off");
    return path.join(this.store.runDir(run.id), "handoff", "HANDOFF.md");
  }

  cancel(runId: string) {
    this.cancelled.add(runId);
    for (const [id, p] of this.pending) {
      if (p.req.runId === runId) {
        this.pending.delete(id);
        p.resolve({ approved: false, note: "run cancelled" });
      }
    }
  }

  // ───────────────────────────── Approvals ─────────────────────────────

  private async requestApproval(
    run: Run,
    partial: Omit<ApprovalRequest, "id" | "runId" | "createdAt">,
  ): Promise<ApprovalDecision> {
    if (this.cancelled.has(run.id)) throw new RunCancelled();
    const req: ApprovalRequest = { id: newId("apr"), runId: run.id, createdAt: now(), ...partial };
    const previous = run.status;
    // Open for a decision before anything is announced: a cancel, or an answer sent as soon as the
    // event arrives, must find it while the status and event are still being stored.
    const waiting = this.opts.approvalHandler ? undefined : this.openApproval(req);
    try {
      await this.setStatus(run, "awaiting_approval");
      await this.emitEvent(run.id, "approval.requested", { ...req });
    } catch (err) {
      this.decide(req.id, { approved: false, note: "approval could not be requested" });
      throw err;
    }
    const decision = await (waiting ?? this.opts.approvalHandler!(req));
    await this.emitEvent(run.id, "approval.decided", { approvalId: req.id, ...decision });
    if (this.cancelled.has(run.id)) throw new RunCancelled();
    await this.setStatus(run, previous === "awaiting_approval" ? "performing" : previous);
    return decision;
  }

  private openApproval(req: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      const timeout = setTimeout(() => {
        this.pending.delete(req.id);
        resolve({ approved: false, note: "approval timed out" });
      }, this.opts.approvalTimeoutMs ?? 24 * 60 * 60 * 1000);
      this.pending.set(req.id, {
        req,
        resolve: (d) => {
          clearTimeout(timeout);
          resolve(d);
        },
      });
    });
  }

  /** Resolve a pending approval (from the web app, the API or another product). */
  decide(approvalId: string, decision: ApprovalDecision): boolean {
    const p = this.pending.get(approvalId);
    if (!p) return false;
    this.pending.delete(approvalId);
    p.resolve(decision);
    return true;
  }

  // ───────────────────────────── State ─────────────────────────────

  private async setStatus(run: Run, status: Run["status"]) {
    run.status = status;
    await this.persist(run);
    await this.emitEvent(run.id, "run.status", { status });
    // The [HRVST] collector is always on: observe each finished run, privacy-filtered, once.
    if (this.hrvst && ["succeeded", "failed", "rehearsed", "handed_off"].includes(status) && !this.observed.has(run.id)) {
      this.observed.add(run.id);
      void this.hrvst
        .observe({ owner: run.owner || "local", note: noteOfRun(run), placeLabel: "architect", placeClass: placeOfRun(run), source: "run", runId: run.id })
        .catch(() => {});
    }
  }

  private async fail(run: Run, error: string) {
    run.error = error;
    await this.setStatus(run, "failed");
  }

  private async persist(run: Run) {
    run.updatedAt = now();
    await this.store.save(run);
  }

  private async emitEvent(runId: string, type: string, data: Record<string, unknown>) {
    const ev: RunEvent = { runId, type, data, at: now() };
    this.emit("event", ev);
    await this.store.appendEvent(ev).catch(() => {});
  }

  async dispose() {
    await Promise.all(this.instruments.map((i) => i.dispose?.()));
  }
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Check attached images: a known type, a sane size, at most MAX_IMAGES. Throws with a message for the person. */
/** Names smaller models use for the installed instruments. */
const INSTRUMENT_ALIASES: Record<string, string> = {
  shell: "workspace", terminal: "workspace", bash: "workspace", files: "workspace", file: "workspace", fs: "workspace",
  filesystem: "workspace", editor: "workspace", code: "workspace", project: "workspace",
  github: "repo", git: "repo", web: "browser", api: "http", fetch: "http",
};

/**
 * A freshly composed step's instruments: the installed ones it names (aliases mapped), and the
 * project workspace when it names none. Without tools a step can only claim it did the work.
 */
export function stepInstruments(names: string[], installed: Set<string>): string[] {
  const out = [...new Set(names.map((n) => (installed.has(n) ? n : Object.hasOwn(INSTRUMENT_ALIASES, n.toLowerCase()) ? INSTRUMENT_ALIASES[n.toLowerCase()]! : n)))].filter((n) => installed.has(n));
  return out.length || !installed.has("workspace") ? out : ["workspace"];
}

export function validImages(images: unknown): ImageAttachment[] {
  if (images === undefined || images === null) return [];
  if (!Array.isArray(images)) throw new Error("images must be a list");
  if (images.length > MAX_IMAGES) throw new Error(`attach at most ${MAX_IMAGES} images`);
  return images.map((img, i) => {
    const o = (img ?? {}) as Record<string, unknown>;
    const mediaType = String(o.mediaType ?? "");
    const base64 = String(o.base64 ?? "").replace(/^data:[^,]*,/, "");
    if (!Object.hasOwn(IMAGE_TYPES, mediaType)) throw new Error(`image ${i + 1}: use PNG, JPEG, WebP or GIF`);
    if (!base64 || base64.length > MAX_IMAGE_BASE64 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) throw new Error(`image ${i + 1} is empty, too large or not base64`);
    return { mediaType, base64 };
  });
}
