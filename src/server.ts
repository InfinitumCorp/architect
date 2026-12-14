import { FixedWindowRateLimiter, apiRateLimitFromEnv } from "./rate-limit.js";
import { DELETE_CONFIRMATION, deleteAccountData } from "./account.js";
import { gitStatus, gitBranches, gitLog, gitBlame, gitConflicts, gitShow, gitDiff, gitStashes, gitWorktrees, gitWorktreeAdd, gitWorktreeRemove, countConflictBlocks } from "./code-git.js";
import { serveNodeLabyrinthProxy } from "./labyrinth/node.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Architect, PerformOptions } from "./architect.js";
import { signalFrom, TriggerRouter } from "./triggers.js";
import { ScoreLibrary } from "./library.js";
import { scheduleFromRequest, ScheduleStore } from "./schedules.js";
import { isLoopbackAddress, openRequestProblem } from "./open-guard.js";
import { hostList, parseGoal, REVIEW_POLICIES, walkthrough } from "./agentic.js";
import { expandMentions, findFiles, runShell, webLookupFromEnv } from "./mentions.js";
import { CodebaseService } from "./code.js";
import { scalvsAgent, scalvsCatalogue, scalvsGoal } from "./scalvs.js";
import { withMemory } from "./memory.js";
import { expandSkill, leadingSlug, RESERVED_SLUGS, slugify } from "./agent-skills.js";
import { runHooks } from "./project-hooks.js";
import { expandCommand, listCommands, readCommand } from "./project-commands.js";
import type { Routine } from "./routines.js";
import { withConnections } from "./connections.js";
import { USER_RULES_MAX, UserRulesError, withUserRules } from "./user-rules.js";
import { HrvstRuleError } from "./hrvst/collector.js";
import { AtRest } from "./crypto/atrest.js";
import { PERMISSIONS, type Autonomy, type Permission, type ReviewPolicy, type RunEvent } from "./types.js";
import { actorName, GUEST_SERVER_ROUTES, GUEST_TASK_LIMIT_MESSAGE, guestCookie, guestFromCookie, guestTaskLimitFromEnv, startsPaidWork } from "./guest-access.js";
import { checkAccess, cidIssuer, cidOwners, createCidVerifier, presentedToken, type CidVerifier } from "./cid.js";
import { InputError, NotFoundError, listLimit, now } from "./policy.js";
import { conjureRoutesFromEnv, toWebRequest, sendWebResponse, type ConjureRouteHandler } from "./conjure/conjure.mjs";
import { openClawRoutesFromEnv, type OpenClawRouteHandler } from "./openclaw/openclaw.mjs";
import { searchRoutesFromEnv, type SearchRoutes } from "./search/search.mjs";
import { mixpanelBoot } from "./mixpanel-boot.js";
import { deepSearchRoute } from "./deep-search.js";
import { CheckpointStore, MAX_CHECKPOINT_FILES } from "./code-checkpoints.js";
import { ignoreStatus } from "./code-ignore.js";
import { MEMORY_FILE, MEMORY_MAX_WRITE_BYTES, readProjectMemory, writeProjectMemory } from "./project-memory.js";
import { aiIgnored } from "./ignore.js";
import { fileOutline, findDefinitions, searchSymbols } from "./code-symbols.js";
import { searchCodebase } from "./codebase-search.js";
import { runDiagnostics } from "./diagnostics.js";
import { deleteNotepad, listNotepads, NotepadError, notepadName, readNotepad, writeNotepad } from "./notepads.js";
import { deleteDocs, DocsError, docsName, getDocs, listDocs, saveDocs } from "./docs.js";
import { diagramFor } from "./code-diagram.js";
import { generateProjectImage, ImageError } from "./code-images.js";
import { generateProjectVideo } from "./code-videos.js";
import { runSubagents } from "./code-subagents.js";
import { chatTurn, chatTurnStream, validateChatMessages } from "./code-chat.js";
import { applyPatch, patchPaths } from "./code-patch.js";
import { planTask, findDependencies, findTodos, projectStats, projectOverview, commitMessage, complete as completeCode, debugOutput, explainCode, findReferences, renameSymbol, fixInstruction, DOCSTRING_INSTRUCTION, CONFLICT_INSTRUCTION, prDescription, refactorInstruction, releaseNotes, reviewChanges, terminalCommand, testsInstruction } from "./code-assist.js";
import { hrvstBoot, relayUsage, usageEndpoint, USAGE_RELAY } from "./hrvst-usage.js";
import { handleGitHubWebhook, WEBHOOK_PATH } from "./github-webhook.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const WEB_ASSETS: Record<string, { file: string; type: string }> = {
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
  "/icon-192.png": { file: "icon-192.png", type: "image/png" },
  "/icon-512.png": { file: "icon-512.png", type: "image/png" },
  "/term/term-bridge.js": { file: "term/term-bridge.js", type: "text/javascript; charset=utf-8" },
  "/term/term-view.js": { file: "term/term-view.js", type: "text/javascript; charset=utf-8" },
  "/term/term-stream.js": { file: "term/term-stream.js", type: "text/javascript; charset=utf-8" },
  "/term/term-input.js": { file: "term/term-input.js", type: "text/javascript; charset=utf-8" },
  "/term/term-render.js": { file: "term/term-render.js", type: "text/javascript; charset=utf-8" },
  "/term/term-session.js": { file: "term/term-session.js", type: "text/javascript; charset=utf-8" },
  "/term/term-markdown.js": { file: "term/term-markdown.js", type: "text/javascript; charset=utf-8" },
  "/term/term-diff.js": { file: "term/term-diff.js", type: "text/javascript; charset=utf-8" },
  "/term/term-todo.js": { file: "term/term-todo.js", type: "text/javascript; charset=utf-8" },
  "/firm-suite.js": { file: "firm-suite.js", type: "text/javascript; charset=utf-8" },
  "/firm-suite.css": { file: "firm-suite.css", type: "text/css; charset=utf-8" },
  "/billing.js": { file: "billing.js", type: "text/javascript; charset=utf-8" },
  "/cumulus-bar.js": { file: "cumulus-bar.js", type: "text/javascript; charset=utf-8" },
  "/amplitude.vendor.js": { file: "amplitude.vendor.js", type: "text/javascript; charset=utf-8" },
  "/amplitude-boot.js": { file: "amplitude-boot.js", type: "text/javascript; charset=utf-8" },
  "/mixpanel.vendor.js": { file: "mixpanel.vendor.js", type: "text/javascript; charset=utf-8" },
  // [HRVST] usage: the official client (verbatim copy of HRVST's src/collector/hrvst-usage.js).
  "/hrvst-usage.js": { file: "hrvst-usage.js", type: "text/javascript; charset=utf-8" },
  "/privacy.html": { file: "privacy.html", type: "text/html; charset=utf-8" },
  // Public account-deletion page (Google Play requires a web URL for deletion requests).
  "/account/delete": { file: "account/delete.html", type: "text/html; charset=utf-8" },
  "/cid-return.html": { file: "cid-return.html", type: "text/html; charset=utf-8" },
  // Interface language (@infinitum/i18n): runtime and build-time catalogs, no model calls.
  "/i18n/i18n.js": { file: "i18n/i18n.js", type: "text/javascript; charset=utf-8" },
  "/i18n/i18n.css": { file: "i18n/i18n.css", type: "text/css; charset=utf-8" },
  "/i18n/start.js": { file: "i18n/start.js", type: "text/javascript; charset=utf-8" },
  "/i18n/catalogs.js": { file: "i18n/catalogs.js", type: "text/javascript; charset=utf-8" },
};
const AUTONOMY: Autonomy[] = ["rehearsal", "accompaniment", "autopilot"];

export interface ServerOptions {
  architect: Architect;
  /** Requests per minute per caller on /v1; 0 turns the limit off. Defaults to ARCHITECT_RATE_LIMIT_PER_MIN (600). */
  apiRateLimitPerMin?: number;
  /** Paid work (runs, searches) a guest address may start per hour; default `ARCHITECT_GUEST_TASKS_PER_HOUR`, then 60. */
  guestTasksPerHour?: number;
  /** The project folder for @-mentions and ! commands. Defaults to the workspace instrument's folder. */
  workspace?: string;
  /** CID repository service; independent of the legacy product API bearer. */
  lbrnthEndpoint?: string;
  triggers?: TriggerRouter;
  /** Machine bearer token on /v1/* (scripts, MCP, the desktop app). People sign in with Cumulus ID. */
  token?: string;
  /** Cumulus IDs (or usernames, handles, emails) who may use /v1 when signed in. Default: ARCHITECT_CID_OWNERS. */
  cidOwners?: string[];
  /** Checks a Cumulus://ID access token. Default: the issuer in CID_ISSUER (https://id.cumuluscloud.app/realms/cumulus). */
  cidVerify?: CidVerifier;
  /** @conjure routes; defaults to CONJURE_URL + CONJURE_PRODUCT_KEY from the environment. */
  conjure?: ConjureRouteHandler;
  /** @scalvs / @scalus routes (SCALVS on OpenClaw); default OPENCLAW_GATEWAY_URL + OPENCLAW_GATEWAY_TOKEN from the environment (off until set). */
  openclaw?: OpenClawRouteHandler;
  search?: SearchRoutes;
  library?: ScoreLibrary;
  schedules?: ScheduleStore;
}

function budget(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, "budgetUsd must be a positive number");
  return n;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function body(req: IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "body too large");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "body must be a JSON object");
  }
}

async function rawBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) break; // the relay answers 413 for anything this long
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

function stringMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, String(x)]));
}

function permissions(v: unknown): Permission[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((p): p is Permission => (PERMISSIONS as readonly string[]).includes(p));
}

/**
 * The Architect HTTP API and the web app (the one-screen view of goal, plan, live actions,
 * decisions waiting for you and the evidence behind every result).
 *
 *   POST /v1/runs                       start a run            { goal, autonomy?, inputs?, startUrl?, permissions?, composeOnly? }
 *   GET  /v1/runs                       list runs
 *   GET  /v1/models                     models a person can pick  { default, options }
 *   GET  /v1/files?q=                   project files for @-mentions (local only)
 *   POST /v1/shell                      run one command in the project, loopback only  { command }
 *   GET  /v1/code/memory?path=          ARCHITECT.md files that apply to a path, root first, loopback only -> { file, files: [{path,text,truncated}] }
 *   POST /v1/code/memory                write the root ARCHITECT.md, loopback only  { content } (64 KB cap)
 *   POST /v1/code/chat                  one terminal chat turn in the project folder, loopback only  { messages: [{role,text}], model? } -> { text, model, usage }
 *   POST /v1/code/chat/stream           the same turn as server-sent events: "delta" {text}, then "done" (reply) or "error" {message}
 *   GET  /v1/runs/:id                   one run
 *   GET  /v1/runs/:id/events            server-sent events (replay + live)
 *   GET  /v1/runs/:id/evidence/:file    evidence file (screenshots)
 *   POST /v1/runs/:id/perform           perform a composed run
 *   POST /v1/runs/:id/recover           resume after a failure or handoff
 *   POST /v1/runs/:id/encore            rerun with new inputs  { inputs, autonomy? }
 *   POST /v1/runs/:id/cancel            cancel
 *   GET  /v1/approvals                  decisions waiting for a person
 *   POST /v1/approvals/:id              decide                 { approved, note?, by? } (by: kept for the operator only)
 *   POST /v1/signals/:product           ecosystem trigger      { type, payload }
 *   GET  /v1/settings                   geo routing preference { geoRouting, effective }
 *   PUT  /v1/settings                   save the preference    { geoRouting }
 *   GET  /v1/openclaw                   is @scalvs connected   { connected, agent }
 *   POST /v1/openclaw                   @scalvs <task>         { text } -> { mention, text, agent }
 *   GET  /v1/search                     is web search connected { connected, engines, answers }
 *   POST /v1/search                     @search <question>     { text | query } -> { answer, sources, ... }
 */
export function createArchitectServer(opts: ServerOptions): Server {
  const { architect } = opts;
  // Per-caller request limit on /v1 (429 + Retry-After). `apiRateLimitPerMin` wins; otherwise the env default.
  const perMinute = opts.apiRateLimitPerMin ?? apiRateLimitFromEnv(process.env.ARCHITECT_RATE_LIMIT_PER_MIN);
  const apiLimiter = perMinute ? new FixedWindowRateLimiter({ limit: perMinute }) : undefined;
  const guestTasks = opts.guestTasksPerHour ?? guestTaskLimitFromEnv(process.env.ARCHITECT_GUEST_TASKS_PER_HOUR);
  const guestTaskLimiter = guestTasks ? new FixedWindowRateLimiter({ limit: guestTasks, windowMs: 3_600_000 }) : undefined;
  const triggers = opts.triggers ?? new TriggerRouter();
  // inf512-v1 at rest: the scores dir and schedules file seal when INF512_MASTER_KEY is set.
  const atRest = new AtRest();
  const library = opts.library ?? new ScoreLibrary(path.join(architect.store.root, "scores"), atRest);
  const schedules = opts.schedules ?? new ScheduleStore(architect.store.root, atRest);
  const background = (p: Promise<unknown>) => p.catch((err) => console.error("[architect]", err));

  // SCALVS teams: agents run in sequence, each building on the previous (SCALVS /CNDCTR/-style). A run
  // in this map carries the original task and the agents still to run; when it succeeds, the next agent
  // starts as a follow-up. A run that pauses for approval or fails does not chain until it succeeds.
  // The limits the person set on the first run (permissions, review, autonomy) hold for every agent after it.
  type Limits = { permissions?: Permission[]; review?: ReviewPolicy; autonomy?: Autonomy };
  const teams = new Map<string, { task: string; rest: string[]; limits: Limits }>();
  architect.on("event", (ev) => {
    if (ev.type !== "run.status" || (ev.data as { status?: string }).status !== "succeeded") return;
    const t = teams.get(ev.runId);
    if (!t) return;
    teams.delete(ev.runId);
    const [nextId, ...rest] = t.rest;
    const agent = nextId ? scalvsAgent(nextId) : undefined;
    if (!agent) return;
    background(
      architect
        .followUp(ev.runId, scalvsGoal(agent, t.task), {
          autonomy: t.limits.autonomy ?? agent.autonomy,
          permissions: t.limits.permissions ? agent.permissions.filter((p) => t.limits.permissions!.includes(p)) : agent.permissions,
          review: t.limits.review,
        })
        .then(async (run) => {
          if (rest.length) teams.set(run.id, { ...t, rest });
          // Waiting for review: it chains on once a person approves it and it succeeds.
          if (!architect.awaitingPlanReview(run)) await architect.perform(run);
        }),
    );
  });

  // Routines: start a run from a saved routine — skill-expanded, memory-recalled, persona-shaped. Used by
  // "run now" and by the optional ticker. A routine run always asks for plan review before risky steps.
  async function runRoutine(routine: Routine) {
    const owner = routine.owner || "local";
    let task = routine.task;
    if (architect.skills) {
      const slug = leadingSlug(task);
      if (slug) { const skill = await architect.skills.get(owner, slug); if (skill) task = expandSkill(task, skill); }
    }
    task = await withProjectCommand(task, opts.workspace ?? architect.workspaceRoot);
    const agent = routine.agent ? scalvsAgent(routine.agent) : undefined;
    const recalled = agent && architect.memory ? await architect.memory.recall(owner, agent.id) : [];
    const rules = (await architect.userRules?.get(owner))?.text;
    const shaped = withUserRules(agent ? withMemory(scalvsGoal(agent, task), recalled) : task, rules);
    const run = await architect.start(shaped, {
      autonomy: agent?.autonomy ?? "accompaniment",
      owner: owner !== "local" ? owner : undefined,
      permissions: agent?.permissions,
      review: "request_review",
    });
    await architect.routines?.markRan(routine.id);
    void architect.activity?.record({ owner, kind: "run.started", runId: run.id, agent: agent?.id, text: `Routine "${routine.name}" started` });
    if (!architect.awaitingPlanReview(run)) background(architect.perform(run));
    return run;
  }
  // Optional ticker — OFF unless ARCHITECT_ROUTINES_TICK is set, so nothing runs on its own unasked.
  if (architect.routines && process.env.ARCHITECT_ROUTINES_TICK) {
    // A routine is marked ran only after planning, which can outlast a tick.
    const starting = new Set<string>();
    const timer = setInterval(() => {
      void (async () => {
        try {
          for (const r of await architect.routines!.due()) {
            if (starting.has(r.id)) continue;
            starting.add(r.id);
            background(
              runRoutine(r)
                // One that cannot start waits for its next slot instead of retrying every tick.
                .catch(async (err) => {
                  await architect.routines!.markRan(r.id);
                  throw err;
                })
                .finally(() => starting.delete(r.id)),
            );
          }
        }
        catch (err) { console.error("[architect] routine tick", err); }
      })();
    }, 60_000);
    if (typeof timer.unref === "function") timer.unref();
  }

  // @conjure: POST /v1/conjure { text } starts a live Conjure forecast; GET /v1/conjure/<ticket> follows it.
  const conjure: ConjureRouteHandler = opts.conjure ?? conjureRoutesFromEnv(process.env, { prefix: "/v1/conjure", source: "architect" });
  // @scalvs / @scalus: POST /v1/openclaw { text } hands the task to the SCALVS agent on the owner's OpenClaw gateway; GET says whether it's connected.
  const openclaw: OpenClawRouteHandler = opts.openclaw ?? openClawRoutesFromEnv(process.env, { prefix: "/v1/openclaw", product: "architect" });
  // @search: POST /v1/search searches the web and answers with numbered citations (off until a search engine is set).
  const search: SearchRoutes = opts.search ?? searchRoutesFromEnv(process.env, { prefix: "/v1/search" });
  // DeepSearch (Grok-style): several planned searches, merged sources, one cited answer.
  const deep = deepSearchRoute(process.env);
  // @web in a goal searches with the same engines (none configured: @web stays plain text).
  const webLookup = webLookupFromEnv(process.env);

  // The coding IDE surface (file tree, editor, inline edit, composer), confined to the project folder.
  const projectRoot = opts.workspace ?? architect.workspaceRoot;
  const codebase = projectRoot ? new CodebaseService(projectRoot, { brainFor: (m) => architect.codeBrain(m) }) : undefined;
  const checkpoints = codebase ? new CheckpointStore(codebase, atRest) : undefined;

  const owners = opts.cidOwners ?? cidOwners(process.env.ARCHITECT_CID_OWNERS);
  const verify = opts.cidVerify ?? createCidVerifier({ issuer: cidIssuer(process.env) });
  const sameToken = (given: string, token: string) => {
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  // Neither a machine token nor Cumulus ID owners configured: open, as a local `architect serve` always was.
  const guestsAllowed = !opts.token && owners.length > 0 && process.env.ARCHITECT_REQUIRE_SIGNIN !== "1";
  // Guests share this computer's browser session (the operator's saved logins) and network, so none for them.
  // Also when guests are now turned off: a run one of them left behind can still be recovered or approved.
  architect.denyGuests("browser");
  const access = (req: IncomingMessage, url: URL) => {
    // The cookie only counts for reads: EventSource and <img> cannot send the header.
    const id = String(req.headers["x-architect-guest"] ?? "") || (req.method === "GET" ? guestFromCookie(req.headers.cookie) : "");
    return checkAccess(presentedToken(req.headers.authorization, url), { apiToken: opts.token, owners, verify, tokenMatches: sameToken, open: true, guest: opts.token || process.env.ARCHITECT_REQUIRE_SIGNIN === "1" ? false : { id } });
  };
  type Allowed = Extract<Awaited<ReturnType<typeof access>>, { ok: true }>;
  /** The Cumulus://ID owner of a request, or "local" when signed out / single-user. */
  const ownerOf = (allowed: Allowed): string => (allowed.by === "cid" && allowed.profile?.cid ? allowed.profile.cid : allowed.by === "guest" ? (allowed.guestId ?? "guest:anon") : "local");
  /** The person's user rules text, if any. */
  const rulesOf = async (allowed: Allowed): Promise<string | undefined> => (await architect.userRules?.get(ownerOf(allowed)))?.text;
  /** A task that still starts with /slug expands with the project's command of that name, if any. */
  const withProjectCommand = async (task: string, root: string | undefined): Promise<string> => {
    const slug = root ? leadingSlug(task) : null;
    if (!slug || !root) return task;
    const body = await readCommand(root, slug).catch(() => undefined);
    return body ? expandCommand(task, slug, body) : task;
  };

  // A bad HRVST_USAGE_ENDPOINT stops the server at start rather than sending tokens somewhere unsafe.
  usageEndpoint(process.env);
  return createServer(async (req, res) => {
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "no-store");
    // A request line like "GET //" is not a URL; thrown here it would be unhandled and stop the server.
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      return json(res, 400, { error: "bad request path" });
    }
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (url.pathname === "/api/labyrinth") {
        // Requests that carry a bearer reach the upstream service, so they get the same per-address floor as /v1.
        if (apiLimiter && /^Bearer /.test(String(req.headers.authorization ?? ""))) {
          const decision = apiLimiter.hit(`addr:${req.socket.remoteAddress ?? "unknown"}`);
          if (!decision.allowed) {
            res.writeHead(429, { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(decision.retryAfterSec) });
            res.end(JSON.stringify({ error: "too many requests; try again shortly" }));
            return;
          }
        }
        return await serveNodeLabyrinthProxy(req, res, opts.lbrnthEndpoint ?? process.env.LBRNTH_ENDPOINT, "architect");
      }
      const assets: Record<string, string> = {
        "app.js": "text/javascript; charset=utf-8", "app.css": "text/css; charset=utf-8",
        "icon.svg": "image/svg+xml", "manifest.webmanifest": "application/manifest+json",
      };
      if (req.method === "GET" && parts.length === 2 && parts[0] === "podium" && assets[parts[1]]) {
        const data = await readFile(path.join(here, "..", "podium", parts[1]));
        res.writeHead(200, { "content-type": assets[parts[1]] });
        res.end(data);
        return;
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/podium")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(await readFile(path.join(here, "..", url.pathname === "/" ? "web" : "podium", "index.html"), "utf8"));
        return;
      }
      if (req.method === "GET" && url.pathname === "/hrvst-boot.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
        res.end(hrvstBoot(process.env));
        return;
      }
      // [HRVST] usage relay: the page posts here (same origin) and HRVST checks the person's own bearer.
      if (url.pathname.startsWith(`${USAGE_RELAY}/`)) {
        const raw = req.method === "POST" ? await rawBody(req, 64 * 1024 + 1) : "";
        const relayed = await relayUsage(new Request(`http://localhost${url.pathname}`, {
          method: req.method,
          headers: { authorization: String(req.headers.authorization ?? ""), "content-type": "application/json" },
          body: req.method === "POST" ? raw : undefined,
        }), process.env);
        if (relayed) {
          res.writeHead(relayed.status, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(await relayed.text());
          return;
        }
      }
      // Bugbot-style review: a signed GitHub pull_request webhook starts a review run (posting waits for approval).
      if (url.pathname === WEBHOOK_PATH) {
        const raw = req.method === "POST" ? await rawBody(req, 1_000_001) : "";
        const env = { ...process.env, GITHUB_TOKEN: process.env.ARCHITECT_GITHUB_REPOS ? process.env.GITHUB_TOKEN : undefined };
        const answer = await handleGitHubWebhook(
          new Request(`http://localhost${url.pathname}`, {
            method: req.method,
            headers: {
              "content-type": "application/json",
              "x-github-event": String(req.headers["x-github-event"] ?? ""),
              "x-hub-signature-256": String(req.headers["x-hub-signature-256"] ?? ""),
            },
            body: req.method === "POST" ? raw : undefined,
          }),
          env,
          async (goal) => {
            const run = await architect.start(goal, { autonomy: "accompaniment" });
            if (!architect.awaitingPlanReview(run)) background(architect.perform(run));
            return run;
          },
        );
        res.writeHead(answer.status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(await answer.text());
        return;
      }
      if (req.method === "GET" && url.pathname === "/mixpanel-boot.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
        res.end(mixpanelBoot(process.env));
        return;
      }
      // Installable web app: manifest, service worker and icons (public, no secrets).
      const asset = req.method === "GET" ? WEB_ASSETS[url.pathname] : undefined;
      if (asset) {
        res.writeHead(200, { "content-type": asset.type, "cache-control": "no-cache" });
        res.end(await readFile(path.join(here, "..", "web", asset.file)));
        return;
      }
      if (url.pathname === "/healthz") return json(res, 200, { ok: true, at: now() });
      if (parts[0] !== "v1") throw new HttpError(404, "not found");
      const allowed = await access(req, url);
      if (!allowed.ok) throw new HttpError(allowed.status, allowed.error);
      const refused = allowed.by === "open" ? openRequestProblem(req) : undefined;
      if (refused) throw new HttpError(403, refused);
      if (apiLimiter) {
        // Counted per signed-in Cumulus ID; machine tokens and loopback callers share one key per address.
        const key = allowed.by === "cid" && allowed.profile?.cid ? `cid:${allowed.profile.cid}` : `addr:${req.socket.remoteAddress ?? "unknown"}`;
        const decision = apiLimiter.hit(key);
        if (!decision.allowed) {
          res.setHeader("retry-after", String(decision.retryAfterSec));
          throw new HttpError(429, "too many requests; try again shortly");
        }
      }

      const [, resource, id, action, file] = parts;
      if (resource === "runs" && id && !/^run_[a-z0-9]+$/i.test(id)) throw new HttpError(400, "invalid run id");

      // A signed-out guest reaches only the routes scoped to them, and only their own runs.
      const guest = allowed.by === "guest" ? ownerOf(allowed) : undefined;
      const mine = async (runId: string): Promise<boolean> => !guest || (await architect.store.load(runId)).owner === guest;
      const requireMine = async (runId: string) => {
        if (!(await mine(runId))) throw new HttpError(404, "run not found");
      };
      if (guest) {
        if (!GUEST_SERVER_ROUTES.has(resource ?? "")) throw new HttpError(401, "Sign in with Cumulus ID.");
        if (resource === "runs" && id) await requireMine(id);
        // Keyed by address: a guest picks their own id, so a per-id limit would not hold.
        if (guestTaskLimiter && startsPaidWork(req.method, parts)) {
          const decision = guestTaskLimiter.hit(req.socket.remoteAddress ?? "unknown");
          if (!decision.allowed) {
            res.setHeader("retry-after", String(decision.retryAfterSec));
            throw new HttpError(429, GUEST_TASK_LIMIT_MESSAGE);
          }
        }
        const sent = String(req.headers["x-architect-guest"] ?? "").toLowerCase();
        if (sent && guest === `guest:${sent}`) res.setHeader("set-cookie", guestCookie(sent, req.headers["x-forwarded-proto"] === "https"));
      }

      const actor = (claimed: unknown) => actorName({ cid: allowed.by === "cid" ? allowed.profile?.cid : undefined, guest: Boolean(guest) }, claimed);

      const project = opts.workspace ?? architect.workspaceRoot;

      // Who is signed in (from the server's point of view) and whether they are a forever admin.
      if (resource === "me" && req.method === "GET") {
        const p = allowed.by === "cid" ? allowed.profile : undefined;
        return json(res, 200, {
          by: allowed.by,
          // "admin" is the Cumulus://ID forever admin only; a local machine token is the operator, not admin.
          admin: allowed.by === "cid" && Boolean(allowed.admin),
          cid: p?.cid,
          email: p?.email,
          username: p?.username,
          name: p?.name,
        });
      }

      if (resource === "models" && req.method === "GET") {
        return json(res, 200, {
          ...architect.models(),
          files: Boolean(project) && !guest,
          shell: Boolean(project) && !guest && loopback(req),
          // The coding IDE (file tree, editor, inline edit, composer) needs the project folder and this computer.
          code: Boolean(codebase) && !guest && loopback(req),
          // SCALVS agents and the always-on [HRVST] collector.
          scalvs: true,
          hrvst: Boolean(architect.hrvst),
          memory: Boolean(architect.memory),
          skills: Boolean(architect.skills),
          activity: Boolean(architect.activity),
          routines: Boolean(architect.routines),
          bots: Boolean(architect.bots),
          connections: Boolean(architect.connections),
          labyrinth: Boolean(opts.lbrnthEndpoint ?? process.env.LBRNTH_ENDPOINT),
          revenueUrl: process.env.REVENUE_URL || undefined,
        });
      }
      // Proof Receipts™: the local tamper-evident chain of verified outcomes.
      if (resource === "receipts") {
        const { ReceiptLedger } = await import("./receipts.js");
        const ledger = new ReceiptLedger(architect.store.root, atRest);
        if (req.method === "GET" && id === "verify") return json(res, 200, await ledger.verify());
        if (req.method === "GET" && id) return json(res, 200, (await ledger.forRun(id)) ?? (() => { throw new HttpError(404, `no receipt for run ${id}`); })());
        if (req.method === "GET") return json(res, 200, await ledger.all());
      }

      // LLM harness AutoDetect: scan this machine and environment for providers.
      // Loopback-only, like shell: another machine's ports and keys are not ours to probe.
      if (resource === "detect" && loopback(req)) {
        const { detectProviders, reportToProviderEntries, writeDetectedCacheSync } = await import("./brains/detect.js");
        if (req.method === "GET" && !id) return json(res, 200, await detectProviders());
        if (req.method === "POST" && id === "adopt") {
          const report = await detectProviders();
          const entries = reportToProviderEntries(report).filter((e) => e.smart);
          writeDetectedCacheSync(architect.store.root, entries);
          return json(res, 200, { adopted: entries.length, entries });
        }
      }

      if (resource === "files" && req.method === "GET") {
        if (!project) return json(res, 200, { files: [] });
        return json(res, 200, { files: await findFiles(project, String(url.searchParams.get("q") ?? "").slice(0, 200)) });
      }
      if (resource === "shell" && req.method === "POST") {
        // A person's own terminal command. Only from this machine: the API may be reachable by others.
        if (!project) throw new HttpError(404, "no project folder");
        if (!loopback(req)) throw new HttpError(403, "commands run only from this computer");
        const command = String((await body(req)).command ?? "").trim();
        if (!command || command.length > 4000) throw new HttpError(400, "command is required (at most 4000 characters)");
        const gate = await runHooks(project, "beforeShellExecution", { command, cwd: project });
        if (!gate.allowed) throw new HttpError(403, gate.message ?? "blocked by a project hook");
        const result = await runShell(command, project);
        await runHooks(project, "afterShellExecution", { command, cwd: project, exit_code: result.code });
        return json(res, 200, result);
      }

      // ── Coding IDE (file tree, editor, inline edit, composer) — local project only ──
      if (resource === "code") {
        if (!codebase) throw new HttpError(404, "no project folder");
        // Reads are allowed to any admitted session; writes and AI edits run only from this computer.
        const needLocal = () => {
          if (!loopback(req)) throw new HttpError(403, "coding edits run only from this computer");
        };
        try {
          if (id === "tree" && req.method === "GET") {
            const p = String(url.searchParams.get("path") ?? "");
            const depth = Math.min(Math.max(Number(url.searchParams.get("depth")) || 2, 1), 4);
            return json(res, 200, { tree: await codebase.tree(p, depth), root: path.basename(codebase.root) });
          }
          if (id === "file" && req.method === "GET") {
            const p = String(url.searchParams.get("path") ?? "");
            if (!p) throw new HttpError(400, "path is required");
            return json(res, 200, await codebase.read(p));
          }
          if (id === "diff" && req.method === "GET") {
            const p = url.searchParams.get("path");
            return json(res, 200, await codebase.diff(p ? String(p) : undefined));
          }
          if (id === "search" && req.method === "GET") {
            const q = String(url.searchParams.get("q") ?? "");
            if (!q) return json(res, 200, { hits: [] });
            const hits = await codebase.search(q, {
              regex: url.searchParams.get("regex") === "1",
              ignoreCase: url.searchParams.get("case") !== "1",
              max: Math.min(Math.max(Number(url.searchParams.get("max")) || 200, 1), 1000),
            });
            return json(res, 200, { hits });
          }
          if (id === "file" && req.method === "PUT") {
            needLocal();
            const b = await body(req, 16_000_000);
            if (!b.path || typeof b.content !== "string") throw new HttpError(400, "path and content are required");
            return json(res, 200, await codebase.write(String(b.path), b.content));
          }
          if (id === "edit" && req.method === "POST") {
            needLocal();
            const b = await body(req, 2_000_000);
            if (!b.path || !b.instruction) throw new HttpError(400, "path and instruction are required");
            return json(res, 200, await codebase.proposeEdit({
              path: String(b.path),
              instruction: String(b.instruction),
              selection: b.selection as { start: number; end: number } | undefined,
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          if (id === "compose" && req.method === "POST") {
            needLocal();
            const b = await body(req, 2_000_000);
            if (!b.instruction) throw new HttpError(400, "instruction is required");
            const context = Array.isArray(b.context) ? b.context.map(String) : [];
            return json(res, 200, await codebase.proposeComposer({
              instruction: String(b.instruction),
              context,
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          // Generate rules (Cursor's /Generate Cursor Rules): a proposed .architect/rules/*.mdc, accepted via /apply.
          if (id === "rules" && action === "generate" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            return json(res, 200, await codebase.proposeRules({
              instruction: typeof b.instruction === "string" ? b.instruction.slice(0, 4_000) : undefined,
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          if (id === "apply" && req.method === "POST") {
            needLocal();
            const b = await body(req, 16_000_000);
            const files = Array.isArray(b.files) ? b.files : b.path ? [{ path: b.path, content: b.content }] : [];
            if (!files.length) throw new HttpError(400, "files (or path + content) are required");
            // Check every entry before anything is written, so a bad one cannot leave a half-applied change.
            for (const f of files as Array<{ path?: unknown; content?: unknown } | null>) {
              if (!f?.path || typeof f.content !== "string") throw new HttpError(400, "each file needs path and content");
            }
            if (files.length > MAX_CHECKPOINT_FILES) throw new HttpError(400, `at most ${MAX_CHECKPOINT_FILES} files per change`);
            const written = [];
            // Save the files as they were first, so the change can be rolled back (Cursor-style checkpoint).
            const checkpoint = await checkpoints!.save(
              (files as Array<{ path: unknown }>).map((f) => String(f.path)),
              typeof b.label === "string" ? b.label : "Before AI changes",
            );
            for (const f of files as Array<{ path: unknown; content: string }>) {
              written.push(await codebase.write(String(f.path), f.content));
              await runHooks(codebase.root, "afterFileEdit", { file_path: String(f.path) });
            }
            return json(res, 200, { written, checkpoint: checkpoint.id });
          }
          // Inline diff from the terminal: approved by the person, then applied strictly (every hunk must
          // match) and checkpointed first, like /apply. Nothing is written when any hunk does not fit.
          if (id === "patch" && req.method === "POST") {
            needLocal();
            const b = await body(req, 2_000_000);
            if (typeof b.diff !== "string" || !b.diff.trim()) throw new HttpError(400, "diff is required");
            let files;
            try {
              const current = new Map<string, string | null>();
              for (const p of patchPaths(b.diff)) {
                await codebase.assertAiAllowed(p);
                try {
                  const f = await codebase.read(p);
                  if (f.truncated) throw new Error(`${p} is too large to patch inline`);
                  current.set(p, f.content);
                } catch (err) {
                  if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
                  current.set(p, null);
                }
              }
              files = applyPatch(b.diff, current);
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : "the patch does not apply");
            }
            const checkpoint = await checkpoints!.save(files.map((f) => f.path), typeof b.label === "string" ? b.label : "Before inline diff");
            const written = [];
            for (const f of files) {
              written.push(await codebase.write(f.path, f.after));
              await runHooks(codebase.root, "afterFileEdit", { file_path: f.path });
            }
            return json(res, 200, { written, checkpoint: checkpoint.id });
          }
          if (id === "symbols" && req.method === "GET") {
            const q = String(url.searchParams.get("q") ?? "");
            const max = Number(url.searchParams.get("max")) || 100;
            return json(res, 200, { symbols: await searchSymbols(codebase, q, max) });
          }
          if (id === "definition" && req.method === "GET") {
            needLocal();
            try {
              return json(res, 200, await findDefinitions(codebase, String(url.searchParams.get("name") ?? ""), Number(url.searchParams.get("max")) || 20));
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : "cannot look that up");
            }
          }
          if (id === "ignored" && req.method === "GET") {
            needLocal();
            try {
              return json(res, 200, await ignoreStatus(codebase, url.searchParams.getAll("path")));
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : "cannot check those paths");
            }
          }
          if (id === "outline" && req.method === "GET") {
            needLocal();
            const p = String(url.searchParams.get("path") ?? "");
            if (!p) throw new HttpError(400, "path is required");
            try {
              return json(res, 200, await fileOutline(codebase, p));
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : "cannot outline that file");
            }
          }
          if (id === "stats" && req.method === "GET") {
            needLocal();
            return json(res, 200, await projectStats(codebase, Number(url.searchParams.get("max")) || 5000));
          }
          if (id === "dependencies" && req.method === "GET") {
            needLocal();
            return json(res, 200, await findDependencies(codebase));
          }
          if (id === "images" && req.method === "POST") {
            // Spends the operator's image-provider key, so it runs only from this computer.
            needLocal();
            const b = await body(req, 20_000);
            try {
              return json(res, 200, await generateProjectImage(codebase.root, b, { env: process.env }));
            } catch (e) {
              if (e instanceof ImageError) throw new HttpError(e.status, e.message);
              throw e;
            }
          }
          if (id === "videos" && req.method === "POST") {
            // Spends the operator's video-provider key, so it runs only from this computer.
            needLocal();
            const b = await body(req, 20_000);
            try {
              return json(res, 200, await generateProjectVideo(codebase.root, b, { env: process.env }));
            } catch (e) {
              if (e instanceof ImageError) throw new HttpError(e.status, e.message);
              throw e;
            }
          }
          if (id === "diagram" && req.method === "GET") {
            needLocal();
            return json(res, 200, await diagramFor(codebase, Number(url.searchParams.get("max")) || 150));
          }
          if (id === "memory" && req.method === "GET") {
            // Project memory (ARCHITECT.md) that applies to the given path, root first. Loopback only.
            needLocal();
            const rel = String(url.searchParams.get("path") ?? "");
            const files = await readProjectMemory(codebase.root, rel ? [rel] : [], { isIgnored: await aiIgnored(codebase.root) });
            return json(res, 200, { file: MEMORY_FILE, files });
          }
          if (id === "memory" && req.method === "POST") {
            // Writes the root ARCHITECT.md only; the fixed file name is never taken from the request.
            needLocal();
            const b = await body(req, MEMORY_MAX_WRITE_BYTES + 1_000);
            if (typeof b.content !== "string") throw new HttpError(400, "content is required");
            try {
              return json(res, 200, await writeProjectMemory(codebase.root, b.content));
            } catch (err) {
              if (err instanceof RangeError) throw new HttpError(413, err.message);
              if (err instanceof Error && /regular file/.test(err.message)) throw new HttpError(409, err.message);
              throw err;
            }
          }
          if (id === "todos" && req.method === "GET") {
            needLocal();
            return json(res, 200, await findTodos(codebase, Number(url.searchParams.get("max")) || 200));
          }
          if (id === "codebase" && req.method === "GET") {
            const q = String(url.searchParams.get("q") ?? "");
            const max = Number(url.searchParams.get("max")) || 8;
            return json(res, 200, { hits: await searchCodebase(codebase.root, q, { max }) });
          }
          if (id === "checkpoints" && req.method === "GET") {
            return json(res, 200, { checkpoints: await checkpoints!.list() });
          }
          if (id === "restore" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            if (typeof b.checkpoint !== "string") throw new HttpError(400, "checkpoint is required");
            try {
              return json(res, 200, await checkpoints!.restore(b.checkpoint));
            } catch (err) {
              if (err instanceof Error && err.message === "unknown checkpoint") throw new HttpError(404, err.message);
              throw err;
            }
          }
          if (id === "review" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            return json(res, 200, await reviewChanges(codebase, brain, { path: typeof b.path === "string" ? b.path : undefined, focus: typeof b.focus === "string" ? b.focus : undefined }));
          }
          if (id === "complete" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.path !== "string" || typeof b.offset !== "number") throw new HttpError(400, "path and offset are required");
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            return json(res, 200, await completeCode(codebase, brain, { path: b.path, offset: b.offset }));
          }
          if (id === "commit-message" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            return json(res, 200, await commitMessage(codebase, brain, { staged: typeof b.staged === "boolean" ? b.staged : undefined }));
          }
          if (id === "pr-description" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            // Text only: nothing is pushed and no pull request is opened.
            return json(res, 200, await prDescription(codebase, brain, { base: typeof b.base === "string" ? b.base : undefined }));
          }
          if (id === "changelog" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            return json(res, 200, await releaseNotes(codebase, brain, { from: typeof b.from === "string" ? b.from : undefined, to: typeof b.to === "string" ? b.to : undefined }));
          }
          // Source control, read-only: status, branches, history (per file too) and blame.
          if (id === "git" && req.method === "GET") {
            needLocal();
            try {
              if (action === "status") return json(res, 200, await gitStatus(codebase));
              if (action === "branches") return json(res, 200, await gitBranches(codebase));
              if (action === "log") return json(res, 200, await gitLog(codebase, { path: url.searchParams.get("path") || undefined, max: Number(url.searchParams.get("max")) || undefined }));
              if (action === "conflicts") return json(res, 200, await gitConflicts(codebase));
              if (action === "stashes") return json(res, 200, await gitStashes(codebase, Number(url.searchParams.get("max")) || undefined));
              if (action === "worktrees") return json(res, 200, await gitWorktrees(codebase));
              if (action === "show") return json(res, 200, await gitShow(codebase, String(url.searchParams.get("ref") ?? "HEAD")));
              if (action === "diff") return json(res, 200, await gitDiff(codebase, { path: url.searchParams.get("path") || undefined, staged: url.searchParams.get("staged") === "1" }));
              if (action === "blame") {
                const p = String(url.searchParams.get("path") ?? "");
                if (!p) throw new HttpError(400, "path is required");
                return json(res, 200, await gitBlame(codebase, p));
              }
            } catch (err) {
              if (err instanceof HttpError) throw err;
              throw new HttpError(400, err instanceof Error ? err.message : String(err));
            }
          }
          // Parallel-agent worktrees (writes): create one in the confined sibling folder, or remove a linked one. Local only.
          if (id === "git" && action === "worktrees" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            try {
              if (b.op === "add") return json(res, 200, await gitWorktreeAdd(codebase, { branch: String(b.branch ?? ""), base: typeof b.base === "string" ? b.base : undefined }));
              if (b.op === "remove") return json(res, 200, await gitWorktreeRemove(codebase, String(b.path ?? "")));
              throw new HttpError(400, 'op must be "add" or "remove"');
            } catch (err) {
              if (err instanceof HttpError) throw err;
              throw new HttpError(400, err instanceof Error ? err.message : String(err));
            }
          }
          if (id === "references" && req.method === "GET") {
            needLocal();
            try {
              return json(res, 200, await findReferences(codebase, String(url.searchParams.get("name") ?? ""), Number(url.searchParams.get("max")) || 200));
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : String(err));
            }
          }
          if (id === "rename" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            try {
              // A proposal only: the person accepts the diffs through /v1/code/apply (which checkpoints them).
              return json(res, 200, await renameSymbol(codebase, String(b.from ?? ""), String(b.to ?? "")));
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : String(err));
            }
          }
          if (id === "tests" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.path !== "string") throw new HttpError(400, "path is required");
            await codebase.assertAiAllowed(codebase.rel(await codebase.resolve(b.path)));
            // A proposal like any composer change: the person accepts the diff through /v1/code/apply.
            return json(res, 200, await codebase.proposeComposer({
              instruction: testsInstruction(b.path, typeof b.framework === "string" ? b.framework.slice(0, 60) : undefined),
              context: [b.path],
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          if ((id === "fix" || id === "docstrings") && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.path !== "string") throw new HttpError(400, "path is required");
            if (id === "fix" && (typeof b.message !== "string" || !b.message.trim())) throw new HttpError(400, "message is required");
            // Proposals only, like inline edit: accepted through /v1/code/apply.
            return json(res, 200, await codebase.proposeEdit({
              path: b.path,
              instruction: id === "fix"
                ? fixInstruction({ message: String(b.message), line: typeof b.line === "number" ? b.line : undefined, code: typeof b.code === "string" ? b.code : undefined })
                : DOCSTRING_INSTRUCTION,
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          if (id === "refactor" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.path !== "string") throw new HttpError(400, "path is required");
            const instruction = refactorInstruction(String(b.kind ?? ""), {
              name: typeof b.name === "string" ? b.name : undefined,
              language: typeof b.language === "string" ? b.language : undefined,
              startLine: typeof b.startLine === "number" ? b.startLine : undefined,
              endLine: typeof b.endLine === "number" ? b.endLine : undefined,
            });
            if (!instruction) throw new HttpError(400, "kind must be extract-function, simplify, translate (with language), add-types or add-error-handling");
            // A proposal only: accepted through /v1/code/apply.
            return json(res, 200, await codebase.proposeEdit({
              path: b.path,
              instruction,
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          if (id === "resolve" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.path !== "string") throw new HttpError(400, "path is required");
            const rel = codebase.rel(await codebase.resolve(b.path));
            await codebase.assertAiAllowed(rel);
            if (!countConflictBlocks((await codebase.read(rel)).content)) throw new HttpError(400, "no merge conflict markers in that file");
            // A proposal only: accepted through /v1/code/apply, which checkpoints it.
            return json(res, 200, await codebase.proposeEdit({
              path: rel,
              instruction: CONFLICT_INSTRUCTION,
              model: typeof b.model === "string" ? b.model : undefined,
              userRules: await rulesOf(allowed),
            }));
          }
          if (id === "plan" && req.method === "POST") {
            needLocal();
            const b = await body(req, 200_000);
            if (typeof b.request !== "string" || !b.request.trim()) throw new HttpError(400, "request is required");
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            // Read-only: the plan is text; building it goes through /v1/code/compose and /apply.
            return json(res, 200, await planTask(codebase, brain, { request: b.request, context: Array.isArray(b.context) ? b.context.map(String) : [] }));
          }
          if (id === "subagents" && req.method === "POST") {
            needLocal();
            const b = await body(req, 200_000);
            if (typeof b.task !== "string" || !b.task.trim()) throw new HttpError(400, "task is required");
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            // Read-only: parallel research subagents answer questions about the project; nothing is edited.
            return json(res, 200, await runSubagents(codebase, brain, { task: b.task, subtasks: Array.isArray(b.subtasks) ? b.subtasks.map(String) : undefined }));
          }
          if (id === "overview" && req.method === "POST") {
            needLocal();
            const b = await body(req);
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            // Read-only: text about the project; nothing is written.
            return json(res, 200, await projectOverview(codebase, brain));
          }
          // The ARCHITECT terminal view: one chat turn in the project folder (local only, read-only reply).
          // Streamed form of the same turn: server-sent events "delta" {text}, then "done" (the reply) or "error" {message}.
          if (id === "chat" && action === "stream" && req.method === "POST") {
            needLocal();
            const b = await body(req, 300_000);
            const model = typeof b.model === "string" ? b.model : undefined;
            let messages: ReturnType<typeof validateChatMessages>;
            try {
              messages = validateChatMessages(b.messages);
            } catch (err) {
              throw new HttpError(400, err instanceof Error ? err.message : "messages are not valid");
            }
            const brain = architect.codeBrain(model);
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
            const send = (event: string, data: unknown) => res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
            try {
              send("done", await chatTurnStream(brain, { messages, cwd: path.basename(codebase.root) }, (delta) => send("delta", { text: delta })));
            } catch (err) {
              send("error", { message: err instanceof Error ? err.message : "the request failed" });
            } finally {
              res.end();
            }
            return;
          }
          if (id === "chat" && req.method === "POST") {
            needLocal();
            const b = await body(req, 300_000);
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            return json(res, 200, await chatTurn(brain, { messages: b.messages, cwd: path.basename(codebase.root), model: typeof b.model === "string" ? b.model : undefined }));
          }
          if (id === "terminal" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.request !== "string" || !b.request.trim()) throw new HttpError(400, "request is required");
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            // Proposed only: the person reads it (risky commands are flagged) and runs it with ! themselves.
            return json(res, 200, await terminalCommand(brain, { request: b.request, shell: typeof b.shell === "string" ? b.shell : undefined }));
          }
          if (id === "debug" && req.method === "POST") {
            needLocal();
            const b = await body(req, 400_000);
            if (typeof b.output !== "string" || !b.output.trim()) throw new HttpError(400, "output is required");
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            // Explains only: a proposed fix comes back as a diff for the person to apply.
            return json(res, 200, await debugOutput(codebase, brain, { output: b.output, command: typeof b.command === "string" ? b.command : undefined }));
          }
          if (id === "explain" && req.method === "POST") {
            needLocal();
            const b = await body(req, 100_000);
            if (typeof b.path !== "string") throw new HttpError(400, "path is required");
            const brain = architect.codeBrain(typeof b.model === "string" ? b.model : undefined);
            return json(res, 200, await explainCode(codebase, brain, {
              path: b.path,
              start: typeof b.start === "number" ? b.start : undefined,
              end: typeof b.end === "number" ? b.end : undefined,
              question: typeof b.question === "string" ? b.question : undefined,
            }));
          }
          // Problems: the project's current type errors (its own tsc, --noEmit). Runs a process, so local only.
          if (id === "diagnostics" && req.method === "GET") {
            needLocal();
            return json(res, 200, await runDiagnostics(codebase.root));
          }
          // Notepads (Cursor's): named project notes that @notepad:name brings into a message.
          if (id === "notepads") {
            if (!action && req.method === "GET") return json(res, 200, { notepads: await listNotepads(codebase.root) });
            if (action && req.method === "GET") {
              const content = await readNotepad(codebase.root, notepadName(decodeURIComponent(action)));
              if (content === undefined) throw new HttpError(404, "no notepad by that name");
              return json(res, 200, { name: action, content });
            }
            if (action && req.method === "PUT") {
              needLocal();
              const b = await body(req, 400_000);
              return json(res, 200, await writeNotepad(codebase.root, decodeURIComponent(action), b.content));
            }
            if (action && req.method === "DELETE") {
              needLocal();
              if (!(await deleteNotepad(codebase.root, decodeURIComponent(action)))) throw new HttpError(404, "no notepad by that name");
              return json(res, 200, { deleted: true });
            }
          }
          // Project slash commands (.architect/commands, .cursor/commands): what /name expands to.
          if (id === "commands" && !action && req.method === "GET") return json(res, 200, { commands: await listCommands(codebase.root) });
          // Docs (Cursor's @Docs): named documentation URLs brought in with @docs:name.
          if (id === "docs") {
            if (!action && req.method === "GET") return json(res, 200, { docs: await listDocs(codebase.root) });
            if (action && req.method === "GET") {
              const entry = await getDocs(codebase.root, docsName(decodeURIComponent(action)));
              if (!entry) throw new HttpError(404, "no docs by that name");
              return json(res, 200, entry);
            }
            if (action && req.method === "PUT") {
              needLocal();
              const b = await body(req, 20_000);
              return json(res, 200, await saveDocs(codebase.root, decodeURIComponent(action), { url: b.url, pages: b.pages }));
            }
            if (action && req.method === "DELETE") {
              needLocal();
              if (!(await deleteDocs(codebase.root, decodeURIComponent(action)))) throw new HttpError(404, "no docs by that name");
              return json(res, 200, { deleted: true });
            }
          }
        } catch (err) {
          if (err instanceof HttpError) throw err;
          if (err instanceof NotepadError) throw new HttpError(err.status, err.message);
          if (err instanceof DocsError) throw new HttpError(err.status, err.message);
          const msg = err instanceof Error ? err.message : String(err);
          if (/outside the project|is not a file|binary file|larger than|did not return|request is required|no AI model|made no change|proposed no|excluded from AI/.test(msg)) {
            throw new HttpError(400, msg);
          }
          throw err;
        }
      }

      // ── SCALVS agents: the Agent Studio catalogue (Researcher, Writer, Coder, Sales, Operator, Support) ──
      if (resource === "scalvs" && !id && req.method === "GET") {
        return json(res, 200, { agents: scalvsCatalogue() });
      }

      // ── SCALVS agent memory: the owner's shared facts + per-agent facts (remember / forget) ──
      if (resource === "memory") {
        if (!architect.memory) throw new HttpError(404, "memory is not available on this server");
        const mem = architect.memory;
        const owner = ownerOf(allowed);
        const admin = allowed.by === "cid" && Boolean(allowed.admin);
        const all = (url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true") && admin;
        if (!id && req.method === "GET") {
          const agent = url.searchParams.get("agent") || undefined;
          if (all) return json(res, 200, { facts: await mem.allOwners(), admin: true });
          return json(res, 200, { ...(await mem.view(owner, agent)), admin });
        }
        if (!id && req.method === "POST") {
          const b = await body(req, 200_000);
          const scope = typeof b.scope === "string" && b.scope !== "user" ? String(b.scope) : "user";
          if (scope !== "user" && !scalvsAgent(scope)) throw new HttpError(400, `unknown memory scope "${scope}"`);
          if (typeof b.text !== "string" || !b.text.trim()) throw new HttpError(400, "text is required");
          const fact = await mem.remember({ owner, scope, text: String(b.text) });
          void architect.activity?.record({ owner, kind: "memory.remembered", agent: scope !== "user" ? scope : undefined, text: `Remembered: ${fact.text}` });
          return json(res, 200, fact);
        }
        if (id === "forget" && req.method === "POST") {
          const b = await body(req, 100_000);
          if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "id is required");
          const r = await mem.forget(owner, String(b.id));
          if (r.forgotten) void architect.activity?.record({ owner, kind: "memory.forgotten", text: "Forgot a fact" });
          return json(res, 200, r);
        }
        if (id === "erase" && req.method === "POST") {
          const r = all ? await mem.eraseAll() : await mem.erase(owner);
          void architect.activity?.record({ owner, kind: "memory.erased", text: `Erased ${r.erased} fact(s)` });
          return json(res, 200, r);
        }
        throw new HttpError(404, "no such memory route");
      }

      // ── Reusable SCALVS skills: save a named instruction, invoke it with /name in a task ──
      if (resource === "skills") {
        if (!architect.skills) throw new HttpError(404, "skills are not available on this server");
        const store = architect.skills;
        const owner = ownerOf(allowed);
        const admin = allowed.by === "cid" && Boolean(allowed.admin);
        const all = (url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true") && admin;
        if (!id && req.method === "GET") return json(res, 200, { skills: all ? await store.listAll() : await store.list(owner), admin });
        if (!id && req.method === "POST") {
          const b = await body(req, 200_000);
          if (typeof b.name !== "string" || !slugify(b.name)) throw new HttpError(400, "a name (letters, numbers or dashes) is required");
          if (RESERVED_SLUGS.has(slugify(b.name))) throw new HttpError(400, `"/${slugify(b.name)}" is a built-in command — pick another name`);
          if (typeof b.body !== "string" || !b.body.trim()) throw new HttpError(400, "body is required");
          try {
            const skill = await store.save({ owner, name: String(b.name), title: typeof b.title === "string" ? b.title : undefined, body: String(b.body) });
            void architect.activity?.record({ owner, kind: "skill.saved", text: `Saved skill /${skill.name}` });
            return json(res, 200, skill);
          } catch (e) { throw new HttpError(400, (e as Error).message); }
        }
        if (id === "remove" && req.method === "POST") {
          const b = await body(req, 100_000);
          if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "id is required");
          const r = await store.remove(owner, String(b.id));
          if (r.removed) void architect.activity?.record({ owner, kind: "skill.removed", text: "Removed a skill" });
          return json(res, 200, r);
        }
        throw new HttpError(404, "no such skills route");
      }

      // ── Activity / audit trail: runs started and memory/skill changes, newest first ──
      if (resource === "activity") {
        if (!architect.activity) throw new HttpError(404, "the activity trail is not available on this server");
        const log = architect.activity;
        const owner = ownerOf(allowed);
        const admin = allowed.by === "cid" && Boolean(allowed.admin);
        const all = (url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true") && admin;
        if (!id && req.method === "GET") return json(res, 200, { activity: all ? await log.listAll() : await log.list(owner), admin });
        if (id === "clear" && req.method === "POST") return json(res, 200, await log.clear(owner));
        throw new HttpError(404, "no such activity route");
      }

      // ── Routines: saved tasks an agent runs on an interval or on demand ──
      if (resource === "routines") {
        if (!architect.routines) throw new HttpError(404, "routines are not available on this server");
        const store = architect.routines;
        const owner = ownerOf(allowed);
        const admin = allowed.by === "cid" && Boolean(allowed.admin);
        const all = (url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true") && admin;
        if (!id && req.method === "GET") return json(res, 200, { routines: all ? await store.listAll() : await store.list(owner), ticking: Boolean(process.env.ARCHITECT_ROUTINES_TICK), admin });
        if (!id && req.method === "POST") {
          const b = await body(req, 200_000);
          if (typeof b.name !== "string" || !b.name.trim()) throw new HttpError(400, "a name is required");
          if (typeof b.task !== "string" || !b.task.trim()) throw new HttpError(400, "a task is required");
          if (b.agent && !scalvsAgent(String(b.agent))) throw new HttpError(400, `unknown SCALVS agent "${b.agent}"`);
          try {
            return json(res, 200, await store.save({
              owner, id: typeof b.id === "string" ? b.id : undefined, name: String(b.name), task: String(b.task),
              agent: b.agent ? String(b.agent) : undefined, everyMinutes: Number(b.everyMinutes) || undefined, enabled: b.enabled !== false,
            }));
          } catch (e) { throw new HttpError(400, (e as Error).message); }
        }
        if (id === "remove" && req.method === "POST") {
          const b = await body(req, 100_000);
          if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "id is required");
          return json(res, 200, await store.remove(owner, String(b.id)));
        }
        if (id === "run" && req.method === "POST") {
          const b = await body(req, 100_000);
          const routine = typeof b.id === "string" ? await store.get(owner, String(b.id)) : undefined;
          if (!routine) throw new HttpError(404, "no such routine");
          return json(res, 202, await runRoutine(routine));
        }
        throw new HttpError(404, "no such routines route");
      }

      // ── Bots: named SCALVS teammates (a base role + a job + optional model/instructions) ──
      if (resource === "bots") {
        if (!architect.bots) throw new HttpError(404, "bots are not available on this server");
        const store = architect.bots;
        const owner = ownerOf(allowed);
        const admin = allowed.by === "cid" && Boolean(allowed.admin);
        const all = (url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true") && admin;
        const roleOk = (r: unknown) => typeof r === "string" && Boolean(scalvsAgent(r));
        if (!id && req.method === "GET") {
          const includeHidden = url.searchParams.get("hidden") === "1";
          return json(res, 200, { bots: all ? await store.listAll() : await store.list(owner, includeHidden), admin });
        }
        if (!id && req.method === "POST") {
          const b = await body(req, 200_000);
          if (typeof b.name !== "string" || !b.name.trim()) throw new HttpError(400, "a name is required");
          if (!roleOk(b.role)) throw new HttpError(400, "a known base role is required (researcher, writer, coder, sales, operator, support)");
          try {
            const botMade = await store.create({
              owner, name: String(b.name), role: String(b.role), roleDescription: typeof b.roleDescription === "string" ? b.roleDescription : "",
              instructions: typeof b.instructions === "string" ? b.instructions : undefined,
              model: typeof b.model === "string" && b.model ? String(b.model) : undefined,
              autonomy: b.autonomy as Autonomy | undefined,
            });
            void architect.activity?.record({ owner, kind: "run.started", agent: botMade.role, text: `Created bot "${botMade.name}"` });
            return json(res, 200, botMade);
          } catch (e) { throw new HttpError(400, (e as Error).message); }
        }
        if (id === "update" && req.method === "POST") {
          const b = await body(req, 200_000);
          if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "id is required");
          if (b.role !== undefined && !roleOk(b.role)) throw new HttpError(400, "unknown base role");
          const patch: Record<string, unknown> = {};
          for (const k of ["name", "role", "roleDescription", "instructions", "model", "autonomy", "pinned", "hidden"]) {
            if (b[k] !== undefined) patch[k] = b[k];
          }
          try { return json(res, 200, await store.update(owner, String(b.id), patch as Parameters<typeof store.update>[2])); }
          catch (e) { throw new HttpError(404, (e as Error).message); }
        }
        if ((id === "remove" || id === "copy") && req.method === "POST") {
          const b = await body(req, 100_000);
          if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "id is required");
          try { return json(res, 200, id === "copy" ? await store.copy(owner, String(b.id)) : await store.remove(owner, String(b.id))); }
          catch (e) { throw new HttpError(404, (e as Error).message); }
        }
        throw new HttpError(404, "no such bots route");
      }

      // ── Connections: the app/MCP/site references a person's bots may use (no secrets stored) ──
      // ── User rules (Cursor User Rules / Grok custom instructions): the person's standing guidance ──
      if (resource === "user-rules" && !id) {
        if (!architect.userRules) throw new HttpError(404, "user rules are not available on this server");
        const owner = ownerOf(allowed);
        if (req.method === "GET") return json(res, 200, { rules: (await architect.userRules.get(owner)) ?? null, max: USER_RULES_MAX });
        if (req.method === "PUT") {
          const b = await body(req, 100_000);
          try {
            const rules = await architect.userRules.set(owner, b.text);
            void architect.activity?.record({ owner, kind: "user-rules.saved", text: rules ? "Saved user rules" : "Cleared user rules" });
            return json(res, 200, { rules: rules ?? null, max: USER_RULES_MAX });
          } catch (err) {
            if (err instanceof UserRulesError) throw new HttpError(400, err.message);
            throw err;
          }
        }
        if (req.method === "DELETE") {
          const r = await architect.userRules.clear(owner);
          if (r.cleared) void architect.activity?.record({ owner, kind: "user-rules.saved", text: "Cleared user rules" });
          return json(res, 200, r);
        }
        throw new HttpError(405, "GET, PUT or DELETE");
      }

      if (resource === "connections") {
        if (!architect.connections) throw new HttpError(404, "connections are not available on this server");
        const store = architect.connections;
        const owner = ownerOf(allowed);
        const admin = allowed.by === "cid" && Boolean(allowed.admin);
        const all = (url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true") && admin;
        if (!id && req.method === "GET") return json(res, 200, { connections: all ? await store.listAll() : await store.list(owner), admin });
        if (!id && req.method === "POST") {
          const b = await body(req, 200_000);
          if (typeof b.name !== "string" || !b.name.trim()) throw new HttpError(400, "a name is required");
          if (typeof b.target !== "string" || !b.target.trim()) throw new HttpError(400, "a target is required");
          try {
            return json(res, 200, await store.create({
              owner, name: String(b.name), kind: typeof b.kind === "string" ? (b.kind as never) : undefined,
              target: String(b.target), note: typeof b.note === "string" ? b.note : undefined,
            }));
          } catch (e) { throw new HttpError(400, (e as Error).message); }
        }
        if (id === "remove" && req.method === "POST") {
          const b = await body(req, 100_000);
          if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "id is required");
          return json(res, 200, await store.remove(owner, String(b.id)));
        }
        throw new HttpError(404, "no such connections route");
      }

      // ── [HRVST] collector (always on): the owner's data-rights export, list and erase ──
      if (resource === "hrvst") {
        if (!architect.hrvst) throw new HttpError(404, "the collector is not available on this server");
        // Each person sees their own observations (keyed by cid); a local open server uses "local".
        const hrvstOwner = ownerOf(allowed);
        // The forever admin may act across every owner with ?all=1.
        const wantsAll = url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true";
        const asAdmin = wantsAll && allowed.by === "cid" && Boolean(allowed.admin);
        if (wantsAll && !asAdmin) throw new HttpError(403, "only the forever admin can act across all owners");
        try {
          if (!id && req.method === "GET") return json(res, 200, { observations: asAdmin ? await architect.hrvst.listAll() : await architect.hrvst.list(hrvstOwner), alwaysOn: true, admin: Boolean(allowed.by === "cid" && allowed.admin) });
          if (id === "export" && req.method === "GET") return json(res, 200, asAdmin ? await architect.hrvst.exportAll() : await architect.hrvst.exportFor(hrvstOwner));
          if (id === "erase" && req.method === "POST") return json(res, 200, asAdmin ? await architect.hrvst.eraseAll() : await architect.hrvst.erase(hrvstOwner));
        } catch (err) {
          if (err instanceof HrvstRuleError) throw new HttpError(err.status, err.message);
          throw err;
        }
      }

      // ── Account deletion: erases everything this server holds for the signed-in person ──
      if (resource === "account" && id === "delete" && !action) {
        if (req.method !== "POST") throw new HttpError(405, "POST");
        const b = await body(req, 10_000);
        if (b.confirm !== DELETE_CONFIRMATION) throw new HttpError(400, `confirm must be "${DELETE_CONFIRMATION}"`);
        const owner = ownerOf(allowed);
        // Schedules hold the person's inputs and would keep running in their name.
        await schedules.update((all) => all.filter((x) => x.owner !== owner));
        return json(res, 200, await deleteAccountData(architect, owner));
      }

      if (resource === "conjure") {
        const handled = await conjure(await toWebRequest(req), { user: "operator" });
        if (handled) return void (await sendWebResponse(res, handled));
      }
      if (resource === "openclaw" && !id) {
        const handled = await openclaw(await toWebRequest(req), { user: "operator" });
        if (handled) return void (await sendWebResponse(res, handled));
      }
      if (resource === "search" && id === "deep" && !action) {
        const handled = await deep(await toWebRequest(req));
        if (handled) return void (await sendWebResponse(res, handled));
      }
      if (resource === "search" && !id) {
        const handled = await search(await toWebRequest(req), { user: "operator" });
        if (handled) return void (await sendWebResponse(res, handled));
      }

      if (resource === "runs" && !id) {
        if (req.method === "GET") {
          const limit = listLimit(url.searchParams.get("limit"));
          return json(res, 200, await architect.store.list(limit, guest));
        }
        if (req.method === "POST") {
          const b = await body(req, 25_000_000);
          // Slash commands at the start of the goal (/plan, /fast, /rehearse, /autopilot) set options.
          const parsed = parseGoal(String(b.goal ?? ""));
          if (!parsed.goal) throw new HttpError(400, "goal is required");
          // A SCALVS team is a sequence of agents; the first shapes this run, the rest follow on success.
          const team = Array.isArray(b.team) ? b.team.map(String) : [];
          if (team.length && (team.length < 2 || !team.every((id) => scalvsAgent(id)))) {
            throw new HttpError(400, "a team needs at least two known SCALVS agents");
          }
          const memOwner = ownerOf(allowed);
          // A saved Bot (a named teammate) staffs the run with its base role plus its job and instructions.
          const bot = !team.length && typeof b.bot === "string" && b.bot && architect.bots ? await architect.bots.get(memOwner, b.bot) : undefined;
          if (b.bot && !team.length && !bot) throw new HttpError(400, `unknown bot "${b.bot}"`);
          // A SCALVS agent (Researcher, Writer, Coder, …) shapes the task with its persona and defaults.
          const agent = team.length ? scalvsAgent(team[0]!) : bot ? scalvsAgent(bot.role) : typeof b.agent === "string" && b.agent ? scalvsAgent(b.agent) : undefined;
          if (b.agent && !team.length && !bot && !agent) throw new HttpError(400, `unknown SCALVS agent "${b.agent}"`);
          // A saved SCALVS skill invoked by its slash command (e.g. "/standup …") expands into the task.
          let task = parsed.goal;
          if (architect.skills) {
            const slug = leadingSlug(task);
            if (slug) {
              const skill = await architect.skills.get(memOwner, slug);
              if (skill) task = expandSkill(task, skill);
            }
          }
          // Otherwise a project command (.architect/commands or .cursor/commands, Cursor-style) by that name.
          if (!guest) task = await withProjectCommand(task, project);
          // A SCALVS persona prepends its standing instructions; a Bot adds its name, job and instructions.
          // Persistent memory is recalled too: the owner's shared facts plus the agent's own facts.
          const recalled = agent && architect.memory ? await architect.memory.recall(memOwner, agent.id) : [];
          const shaped = bot && agent
            ? withMemory(`${scalvsGoal(agent, task)}\n\nYou are "${bot.name}"${bot.roleDescription ? `, whose job is: ${bot.roleDescription}` : ""}.${bot.instructions ? `\n${bot.instructions}` : ""}`, recalled)
            : agent ? withMemory(scalvsGoal(agent, task), recalled) : task;
          // The owner's saved connections are surfaced to a staffed run as "tools available to you".
          const conns = agent && architect.connections ? await architect.connections.summaryFor(memOwner) : [];
          // The person's own user rules (Cursor User Rules / Grok custom instructions) follow them into every run.
          const userRules = (await architect.userRules?.get(memOwner))?.text;
          const shapedWithConns = withUserRules(withConnections(shaped, conns), userRules);
          // @path mentions bring those files' contents along, like Claude Code and Cursor.
          // @run:<id> (Cursor's @Past Chats) brings in one of the person's own earlier runs.
          const runs = async (rid: string) => {
            const r = await architect.store.load(rid).catch(() => undefined);
            const admin = allowed.by === "cid" && Boolean(allowed.admin);
            return r && (admin || (r.owner ?? "local") === memOwner) ? r : undefined;
          };
          // Mentions read the operator's files, notes and docs, so a guest's stay plain text.
          const goal = project && !guest ? await expandMentions(shapedWithConns, project, { web: webLookup, webText: task, runs }) : shapedWithConns;
          const autonomy = (AUTONOMY.includes(b.autonomy as Autonomy) ? b.autonomy : parsed.autonomy ?? bot?.autonomy ?? agent?.autonomy ?? "accompaniment") as Autonomy;
          const review = (REVIEW_POLICIES.includes(b.review as ReviewPolicy) ? b.review : parsed.review) as ReviewPolicy | undefined;
          const hostsIn = (b.hosts ?? {}) as Record<string, unknown>;
          const hosts = { allow: hostList(hostsIn.allow), block: hostList(hostsIn.block) };
          const startOpts = {
            autonomy,
            inputs: stringMap(b.inputs),
            startUrl: b.startUrl ? String(b.startUrl) : undefined,
            // The signed-in person owns the run, so their [HRVST] observations are keyed to their cid.
            owner: allowed.by === "cid" ? allowed.profile?.cid : guest,
            permissions: permissions(b.permissions) ?? agent?.permissions,
            budgetUsd: budget(b.budgetUsd),
            review,
            hosts: hosts.allow || hosts.block ? hosts : undefined,
            knowledge: b.knowledge !== false,
            model: typeof b.model === "string" && b.model ? b.model.slice(0, 200) : bot?.model,
            images: b.images as PerformOptions["images"],
          };
          // A follow-up continues an earlier run in the same session, carrying its outcome as context.
          if (typeof b.followUp === "string" && b.followUp) await requireMine(b.followUp);
          const run = await (typeof b.followUp === "string" && b.followUp
            ? architect.followUp(b.followUp, goal, startOpts)
            : architect.start(goal, startOpts)
          ).catch((err: unknown) => {
            if (err instanceof Error && /unknown model|image|images must/.test(err.message)) throw new HttpError(400, err.message);
            throw err;
          });
          // Register the rest of the team so it chains when this run succeeds.
          if (team.length > 1) {
            const chosen = AUTONOMY.includes(b.autonomy as Autonomy) ? (b.autonomy as Autonomy) : parsed.autonomy;
            teams.set(run.id, { task, rest: team.slice(1), limits: { permissions: permissions(b.permissions), review, autonomy: chosen } });
          }
          // Activity trail: note the run was started, and how it was staffed.
          void architect.activity?.record({
            owner: memOwner, kind: "run.started", runId: run.id, agent: agent?.id,
            text: team.length ? `Team run started: ${team.join(" → ")}` : bot ? `Bot "${bot.name}" run started` : agent ? `${agent.name} run started` : "Run started",
          });
          if (!b.composeOnly && !architect.awaitingPlanReview(run)) background(architect.perform(run));
          return json(res, 202, run);
        }
      }

      if (resource === "runs" && id) {
        if (req.method === "GET" && !action) return json(res, 200, await architect.store.load(id));
        if (req.method === "GET" && action === "handoff") {
          await architect.store.load(id);
          const markdown = await readFile(path.join(architect.store.runDir(id), "handoff", "HANDOFF.md"), "utf8").catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") throw new HttpError(404, "no handoff notes for this run");
            throw err;
          });
          return json(res, 200, { markdown });
        }
        if (req.method === "GET" && action === "estimate") {
          const run = await architect.store.load(id);
          return json(res, 200, architect.estimate(run.score));
        }
        if (req.method === "GET" && action === "walkthrough") {
          const md = walkthrough(await architect.store.load(id));
          res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
          res.end(md);
          return;
        }
        // Awaited so an unknown run is a 404 here, not an unhandled rejection that stops the server.
        if (req.method === "GET" && action === "events") return await streamEvents(req, res, architect, id);
        if (req.method === "GET" && action === "evidence" && file) {
          if (!/^[\w.-]+\.png$/.test(file)) throw new HttpError(400, "bad evidence name");
          // Through the store so a sealed (inf512-v1) evidence file is decrypted on the way out.
          // Read before the headers, so a missing file is a 404 rather than an empty image.
          const png = await architect.store.getFile(id, `evidence/${file}`).catch((err: unknown) => {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new HttpError(404, `no evidence file ${file}`);
            throw err;
          });
          res.writeHead(200, { "content-type": "image/png" });
          res.end(png);
          return;
        }
        if (req.method === "POST") {
          const b = await body(req);
          if (action === "perform") {
            let run = await architect.store.load(id);
            if (architect.isActive(id)) throw new HttpError(409, "run is already performing");
            if (run.status !== "composed") throw new HttpError(409, `run is ${run.status}`);
            if (architect.awaitingPlanReview(run)) run = await architect.approvePlan(id, actor(b.by));
            background(architect.perform(run));
            return json(res, 202, { ok: true });
          }
          if (action === "recover") {
            if (architect.isActive(id)) throw new HttpError(409, "run is still performing");
            const current = await architect.store.load(id);
            // A finished run can't be recovered (Architect.recover refuses it); say so here instead of
            // answering 202 and letting that refusal surface only in the background log.
            if (["succeeded", "rehearsed"].includes(current.status)) throw new HttpError(409, "run already finished (" + current.status + ")");
            if (architect.awaitingPlanReview(current)) throw new HttpError(409, "run is waiting for plan review");
            const budgetUsd = budget(b.budgetUsd);
            // Answer once the run is performing again, so the caller does not read its old final status.
            await new Promise<void>((started) => background(architect.recover(id, { budgetUsd, onStarted: started }).finally(started)));
            return json(res, 202, { ok: true });
          }
          if (action === "encore") {
            if (architect.awaitingPlanReview(await architect.store.load(id))) throw new HttpError(409, "run is waiting for plan review");
            const autonomy = AUTONOMY.includes(b.autonomy as Autonomy) ? (b.autonomy as Autonomy) : undefined;
            const run = await architect.prepareEncore(id, stringMap(b.inputs), autonomy, budget(b.budgetUsd));
            background(architect.perform(run));
            return json(res, 202, { ...run, ok: true });
          }
          if (action === "comments") {
            const text = String(b.text ?? "");
            const target = String(b.target ?? "score");
            try {
              return json(res, 201, await architect.comment(id, target, text, actor(b.by)));
            } catch (err) {
              if (err instanceof Error && /required|unknown comment target/.test(err.message)) throw new HttpError(400, err.message);
              throw err;
            }
          }
          if (action === "cancel") {
            await architect.store.load(id);
            if (!architect.isActive(id)) throw new HttpError(409, "run is not performing");
            architect.cancel(id);
            return json(res, 202, { ok: true });
          }
        }
      }

      if (resource === "scores") {
        if (req.method === "GET" && !id) return json(res, 200, await library.list());
        if (req.method === "GET" && id && !action) return json(res, 200, await library.get(id));
        if (req.method === "POST" && id === "import" && !action) return json(res, 201, await library.import(await body(req)));
        if (req.method === "POST" && !id) {
          const b = await body(req);
          const run = await architect.store.load(String(b.runId ?? ""));
          const saved = await library.save(String(b.name ?? ""), run.score, {
            description: b.description ? String(b.description) : undefined,
            author: b.author ? String(b.author) : undefined,
          });
          return json(res, 201, saved);
        }
        if (req.method === "POST" && id && action === "play") {
          const b = await body(req);
          const saved = await library.get(id);
          const run = await architect.prepare(saved.score, {
            // As with any run, the signed-in person owns it.
            owner: allowed.by === "cid" ? allowed.profile?.cid : undefined,
            inputs: stringMap(b.inputs),
            autonomy: AUTONOMY.includes(b.autonomy as Autonomy) ? (b.autonomy as Autonomy) : "accompaniment",
            budgetUsd: budget(b.budgetUsd),
            source: `score:${id}`,
          });
          background(architect.perform(run));
          return json(res, 202, run);
        }
        if (req.method === "DELETE" && id) {
          await library.remove(id);
          return json(res, 200, { ok: true });
        }
      }

      if (resource === "schedules") {
        if (req.method === "GET") return json(res, 200, await schedules.list());
        if (req.method === "POST" && !id) {
          const b = await body(req);
          const s = scheduleFromRequest(b, {
            owner: allowed.by === "cid" ? allowed.profile?.cid : undefined,
            budgetUsd: budget(b.budgetUsd),
          });
          await library.get(s.score); // must exist
          await schedules.upsert(s);
          return json(res, 201, s);
        }
        if (req.method === "DELETE" && id) {
          await schedules.remove(id);
          return json(res, 200, { ok: true });
        }
      }

      if (resource === "knowledge" && req.method === "GET") {
        const q = String(url.searchParams.get("q") ?? "").slice(0, 500);
        // Earlier runs' knowledge spans everyone's work.
        return json(res, 200, q && !guest ? await architect.knowledge(q) : []);
      }

      if (resource === "approvals") {
        if (req.method === "GET" && !id) {
          const pending = architect.pendingApprovals;
          const visible = await Promise.all(pending.map((p) => mine(p.runId)));
          return json(res, 200, pending.filter((_, i) => visible[i]));
        }
        if (req.method === "POST" && id) {
          const b = await body(req);
          if (typeof b.approved !== "boolean") throw new HttpError(400, "approved must be a boolean");
          const target = architect.pendingApprovals.find((p) => p.id === id);
          if (guest && !(target && (await mine(target.runId)))) throw new HttpError(404, "no pending approval with that id");
          const ok = architect.decide(id, {
            approved: b.approved === true,
            note: b.note ? String(b.note) : undefined,
            by: actor(b.by) ?? "api",
          });
          if (!ok) throw new HttpError(404, "no pending approval with that id");
          return json(res, 200, { ok: true });
        }
      }

      if (resource === "settings" && !id) {
        if (req.method === "GET") {
          return json(res, 200, { geoRouting: architect.geoRouting, effective: architect.geoRoutingEffective });
        }
        if (req.method === "PUT") {
          const b = await body(req);
          if (typeof b.geoRouting !== "boolean") throw new HttpError(400, "geoRouting must be true or false");
          await architect.setGeoRouting(b.geoRouting);
          return json(res, 200, { geoRouting: architect.geoRouting, effective: architect.geoRoutingEffective });
        }
      }

      if (resource === "signals" && id && req.method === "POST") {
        const signal = signalFrom(id, await body(req));
        const match = triggers.match(signal);
        if (!match) return json(res, 202, { accepted: true, started: false, reason: "no trigger rule matches" });
        const run = await architect.start(match.goal, {
          autonomy: match.autonomy ?? "accompaniment",
          permissions: match.permissions,
          startUrl: match.startUrl,
          trigger: signal,
          // As with any run, a signed-in person owns what they start.
          owner: allowed.by === "cid" ? allowed.profile?.cid : undefined,
        });
        background(architect.perform(run));
        return json(res, 202, { accepted: true, started: true, runId: run.id });
      }

      throw new HttpError(404, "not found");
    } catch (err) {
      const status =
        err instanceof HttpError ? err.status
        : err instanceof InputError || (err as Error)?.name === "ZodError" ? 400
        : err instanceof NotFoundError || (err as NodeJS.ErrnoException).code === "ENOENT" ? 404
        : 500;
      if (status === 500) console.error("[architect]", err);
      let message = err instanceof Error ? err.message : String(err);
      // A file system error names folders on this computer: not something to send to a caller.
      if ((err as NodeJS.ErrnoException).code === "ENOENT") message = "not found";
      // The model client has no credentials: say how to fix it instead of passing the SDK's wording on.
      if (/authentication method|api[_ ]?key|401/i.test(message) && status === 500) {
        message = "No AI model is configured on the server. Start OmniRoute (or set OMNIROUTE_URL and OMNIROUTE_API_KEY) in its .env and restart `architect serve`.";
      }
      if (!res.headersSent) json(res, status, { error: message });
      else res.end();
    }
  });
}

async function streamEvents(req: IncomingMessage, res: ServerResponse, architect: Architect, runId: string) {
  await architect.store.load(runId); // 404s if unknown
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.flushHeaders();
  const send = (ev: RunEvent) => {
    if (open) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };
  // Subscribe before reading the stored log: an event emitted while the log is being
  // replayed must not fall in the gap between the snapshot and the live feed.
  const buffered: RunEvent[] = [];
  let live = false;
  let open = true;
  const listener = (ev: RunEvent) => {
    if (ev.runId !== runId) return;
    if (live) send(ev);
    else buffered.push(ev);
  };
  architect.on("event", listener);
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  const stop = () => {
    open = false;
    clearInterval(ping);
    architect.off("event", listener);
  };
  req.on("close", stop);
  try {
    for (const ev of await architect.store.events(runId)) {
      // The same event may sit in both the snapshot and the buffer; deliver it exactly once.
      const i = buffered.findIndex((b) => b.type === ev.type && b.at === ev.at && JSON.stringify(b.data) === JSON.stringify(ev.data));
      if (i >= 0) buffered.splice(i, 1);
      send(ev);
    }
    live = true;
    for (const ev of buffered.splice(0)) send(ev);
    // Tells a reader the stored log is over: a final status seen before this may be an earlier attempt's.
    if (open) res.write(": replayed\n\n");
  } catch (err) {
    stop();
    throw err;
  }
}

/** True for requests from this computer. */
function loopback(req: IncomingMessage): boolean {
  return isLoopbackAddress(req.socket.remoteAddress ?? "");
}
