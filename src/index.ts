import "./legacy-env.js";
import path from "node:path";
import { AnthropicBrain, type AnthropicBrainOptions, type Brain } from "./brain.js";
import { brainFromEnv } from "./brains/config.js";
import { AtRest } from "./crypto/atrest.js";
import { Conductor, type ConductorOptions } from "./conductor.js";
import { BrowserInstrument, type BrowserInstrumentOptions } from "./instruments/browser.js";
import { EcosystemInstrument } from "./instruments/ecosystem.js";
import { HttpInstrument } from "./instruments/http.js";
import { GitHubInstrument } from "./instruments/github.js";
import { WorkspaceInstrument } from "./instruments/workspace.js";
import { HrvstCollector } from "./hrvst/index.js";
import { MemoryStore } from "./memory.js";
import { AgentSkillStore } from "./agent-skills.js";
import { ActivityLog } from "./activity.js";
import { RoutineStore } from "./routines.js";
import { BotStore } from "./bots.js";
import { ConnectionStore } from "./connections.js";
import { UserRulesStore } from "./user-rules.js";
import { RunSupervisor, supervisorFromEnv } from "./supervisor.js";
import { RunStore } from "./store.js";
import { DocumentsInstrument } from "./instruments/documents.js";
import { SafetyInstrument } from "./instruments/safety.js";
import type { Instrument } from "./instruments/types.js";
export { DocumentsInstrument } from "./instruments/documents.js";
export { SafetyInstrument } from "./instruments/safety.js";
export { PlaywrightMcpInstrument, type PlaywrightMcpOptions } from "./instruments/playwright-mcp.js";
export { runSafetyChecks, formatResults, installGitSecretsHooks, CHECKS as SAFETY_CHECKS, type CheckResult } from "./safety/scanners.js";

export {
  runEval,
  execProgram,
  passAtK,
  buildProgram,
  extractCode,
  loadTasks,
  brainSampler,
  fileSampler,
  formatReport,
  type EvalTask,
  type EvalReport,
  type Sampler,
} from "./evals/humaneval.js";

export * from "./types.js";
export { RunSupervisor, supervisorFromEnv, workspaceKey, type SupervisorOptions, type WorkspaceSeed, type RetainPolicy } from "./supervisor.js";
export { evaluateCommand, policyFrom, loadPolicyFile, DEFAULT_POLICY as DEFAULT_COMMAND_POLICY, type CommandPolicy, type CommandRule, type CommandDecision } from "./sandbox/execpolicy.js";
export { sandboxFor, PassthroughSandbox, RuntimeSandbox, type CommandSandbox, type SandboxLimits, type SandboxMode } from "./sandbox/runtime.js";
export { Conductor } from "./conductor.js";
export type { ConductorOptions, ComposeOptions, PerformOptions } from "./conductor.js";
export { AnthropicBrain, ScoreDraftSchema } from "./brain.js";
export { OpenAICompatBrain, ModelCallError, type OpenAICompatOptions } from "./brains/openai.js";
export { RouterBrain, DEFAULT_POLICY, type Candidate, type RouterPolicy, type Tier, type Task } from "./brains/router.js";
export { brainFromEnv, loadModelsFile, modelsFromEnv, ModelsFileSchema } from "./brains/config.js";
export type { Brain, ScoreDraft, TurnRequest, TurnResult } from "./brain.js";
export { RunStore } from "./store.js";
export { gate, annotateDecision, classifyByLabel, classifyCommand } from "./policy.js";
export { checkAccess, createCidVerifier, cidOwners, cidIssuer, isCidOwner, isForeverAdmin, FOREVER_ADMIN, CID_CLIENT, DEFAULT_CID_ISSUER, type CidProfile, type CidVerifier, type Access } from "./cid.js";
export { GeoHook, geoNote, targetsOf } from "./geo/hook.js";
export { geoRoutingEnabled, readGeoSettings, writeGeoSettings } from "./geo/settings.js";
export { loadGeoIpList, loadGeoSiteList, GeoIpList, GeoSiteList } from "./geo/dat.js";
export { BrowserInstrument } from "./instruments/browser.js";
export { WorkspaceInstrument } from "./instruments/workspace.js";
export { HttpInstrument } from "./instruments/http.js";
export { EcosystemInstrument, INFINITUM_PRODUCTS, productsFromEnv } from "./instruments/ecosystem.js";
export type { Instrument, ToolSpec, ToolContext, ToolOutput } from "./instruments/types.js";
export { TriggerRouter, type TriggerRule } from "./triggers.js";
export { ScoreLibrary, type SavedScore, digestOf } from "./library.js";
export { Scheduler, ScheduleStore, validateSchedule, isDue, type Schedule } from "./schedules.js";
export { estimateCost, costOf, type RunUsage, type TurnUsage } from "./usage.js";
export { createConductorServer } from "./server.js";
export { CodebaseService } from "./code.js";
export type { TreeNode, FileContents, EditProposal, CodebaseOptions } from "./code.js";
export { SCALVS_AGENTS, scalvsAgent, scalvsGoal, scalvsCatalogue, type ScalvsAgent } from "./scalvs.js";
export { HrvstCollector, HrvstRuleError, privacyFilter, RESTRICTED, placeOfRun, noteOfRun } from "./hrvst/index.js";
export type { Observation, ObservationExport, ObserveInput, PlaceClass } from "./hrvst/index.js";
export { MemoryStore, withMemory } from "./memory.js";
export type { MemoryFact, MemoryScope, MemoryView } from "./memory.js";
export { AgentSkillStore, expandSkill, leadingSlug, slugify, RESERVED_SLUGS } from "./agent-skills.js";
export type { AgentSkill } from "./agent-skills.js";
export { ActivityLog } from "./activity.js";
export type { ActivityEntry, ActivityKind } from "./activity.js";
export { RoutineStore } from "./routines.js";
export type { Routine } from "./routines.js";
export { BotStore } from "./bots.js";
export type { Bot } from "./bots.js";
export { ConnectionStore, withConnections } from "./connections.js";
export { UserRulesStore, withUserRules, userRulesPrompt, USER_RULES_MAX } from "./user-rules.js";
export type { Connection, ConnectionKind } from "./connections.js";

export interface CreateConductorOptions extends Partial<Omit<ConductorOptions, "brain" | "instruments">> {
  brain?: Brain;
  brainOptions?: AnthropicBrainOptions;
  browser?: BrowserInstrumentOptions | false;
  /** Folder Conductor may read, write and run commands in. Defaults to <dataDir>/workspace. */
  workspace?: string | false;
  /** Give each run its own folder under the workspace. Defaults to CONDUCTOR_ISOLATION=per-run. */
  supervisor?: RunSupervisor | false;
  /** Use this browser instrument instead of the built-in one (e.g. `await PlaywrightMcpInstrument.start()`). */
  browserInstrument?: Instrument;
  /** Read documents with markitdown when it is installed. Default true. */
  documents?: boolean;
  /** Offer the `safety_scan` tool (osv-scanner, git-secrets, SkillSpector, garak when installed). Default true. */
  safety?: boolean;
  http?: boolean;
  ecosystem?: boolean;
  /**
   * Cloud coding on GitHub (repo_* tools, PR review). On when GITHUB_TOKEN and CONDUCTOR_GITHUB_REPOS are
   * both set (a token alone is common on developer machines, so the repo list is the opt-in); false turns it off.
   */
  github?: false;
}

/** An Conductor with the standard instruments: browser, workspace, HTTP and the Infinitum ecosystem. */
export function createConductor(opts: CreateConductorOptions = {}): Conductor {
  const dataDir = path.resolve(opts.dataDir ?? process.env.CONDUCTOR_DATA_DIR ?? ".conductor");
  // inf512-v1 encryption at rest; without INF512_MASTER_KEY this is a pass-through (plaintext).
  const atRest = new AtRest();
  const instruments: Instrument[] = [];
  if (opts.browserInstrument) instruments.push(opts.browserInstrument);
  else if (opts.browser !== false) instruments.push(new BrowserInstrument(opts.browser ?? {}));
  if (opts.workspace !== false) {
    const root = path.resolve(opts.workspace ?? process.env.CONDUCTOR_WORKSPACE ?? path.join(dataDir, "workspace"));
    const supervisor = opts.supervisor === false ? undefined : (opts.supervisor ?? supervisorFromEnv(root));
    void supervisor?.reclaimStale().catch(() => {});
    const workspace = new WorkspaceInstrument(root, { supervisor });
    instruments.push(workspace);
    if (opts.documents !== false) instruments.push(new DocumentsInstrument(workspace));
    if (opts.safety !== false) instruments.push(new SafetyInstrument(workspace));
  }
  if (opts.http !== false) instruments.push(new HttpInstrument());
  if (opts.ecosystem !== false) instruments.push(new EcosystemInstrument());
  const ghRepos = (process.env.CONDUCTOR_GITHUB_REPOS ?? "").split(",").map((r) => r.trim()).filter(Boolean);
  if (opts.github !== false && process.env.GITHUB_TOKEN && ghRepos.length) instruments.push(new GitHubInstrument({ token: process.env.GITHUB_TOKEN, repos: ghRepos }));
  return new Conductor({
    ...opts,
    dataDir,
    brain: opts.brain ?? (opts.brainOptions ? new AnthropicBrain(opts.brainOptions) : brainFromEnv(process.env, process.cwd(), dataDir)),
    instruments,
    // inf512-v1 at rest: RunStore and every silo seal their files when a key is configured.
    store: opts.store ?? new RunStore(dataDir, atRest),
    // The [HRVST] collector is always on: no flag turns it off.
    hrvst: opts.hrvst ?? new HrvstCollector(dataDir, atRest),
    memory: opts.memory ?? new MemoryStore(dataDir, atRest),
    skills: opts.skills ?? new AgentSkillStore(dataDir, atRest),
    activity: opts.activity ?? new ActivityLog(dataDir, atRest),
    routines: opts.routines ?? new RoutineStore(dataDir, atRest),
    bots: opts.bots ?? new BotStore(dataDir, atRest),
    connections: opts.connections ?? new ConnectionStore(dataDir, atRest),
    userRules: opts.userRules ?? new UserRulesStore(dataDir),
  });
}

export { createConductorLabyrinth } from "./labyrinth/index.js";
