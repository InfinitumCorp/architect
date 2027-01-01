/**
 * /CNDCTR/ on Cloudflare Workers.
 *
 *   /               the web app (static assets, see wrangler.jsonc)
 *   /healthz        liveness
 *   /free/v1/...    the free open-weight model (no key; see src/free.ts)
 *   /api/labyrinth  relay to the central Labyrinth service (see LABYRINTH.md)
 *   /v1/...         the API, handled by one Durable Object ("Conductor") that owns the
 *                   Conductor instance, so approvals and live runs behave as in `conductor serve`
 *
 * Browser: Cloudflare Browser Rendering (BROWSER binding). Storage: the shared Supabase
 * project, schema `architect` (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY secret).
 * Model: the same env settings as the CLI (ANTHROPIC_API_KEY, OMNIROUTE_URL, CONDUCTOR_OPENAI_*).
 */
import { withLegacyEnv } from "./legacy-env.js";
import { DurableObject } from "cloudflare:workers";
import { launch, type BrowserWorker } from "@cloudflare/playwright";
import type { Browser } from "playwright";
import { accountDeletionNotice, DELETE_CONFIRMATION } from "./account.js";
import { Conductor as ConductorEngine, type PerformOptions } from "./conductor.js";
import { brainFromEnv, hasExplicitModelConfig } from "./brains/config.js";
import { OpenAICompatBrain } from "./brains/openai.js";
import { DEFAULT_WORKERS_AI_MODEL, WORKERS_AI_BASE_URL, workersAiFetch, type AiBinding } from "./brains/workersai.js";
import { budgetedAI } from "./brains/ai-budget.mjs";
import { langfuseFromEnv, tracedAI } from "./brains/ai-langfuse.mjs";
import { DurableRunStore, DurableScheduleStore, DurableScoreLibrary } from "./stores/durable.js";
import { conjureRoutesFromEnv } from "./conjure/conjure.mjs";
import { openClawRoutesFromEnv } from "./openclaw/openclaw.mjs";
import { searchRoutesFromEnv } from "./search/search.mjs";
import { deepSearchRoute } from "./deep-search.js";
import { BrowserInstrument } from "./instruments/browser.js";
import { EcosystemInstrument } from "./instruments/ecosystem.js";
import { HttpInstrument } from "./instruments/http.js";
import { GitHubInstrument } from "./instruments/github.js";
import { handleGitHubWebhook, WEBHOOK_PATH } from "./github-webhook.js";
import postgres from "postgres";
import { postgresCaller, SupabaseRunStore, type UnsafeSql } from "./stores/supabase.js";
import { publicDownload, uploadDownload, type DownloadBucket } from "./downloads.js";
import { freeModel, type RateLimiter } from "./free.js";
import { mixpanelBootResponse } from "./mixpanel-boot.js";
import { hrvstBoot, relayUsage, USAGE_RELAY } from "./hrvst-usage.js";
import { InputError, listLimit, NotFoundError, permissionLimit } from "./policy.js";
import { proxyLabyrinthRequest, useLabyrinthServiceBinding } from "./labyrinth/proxy.js";
import { hostList, parseGoal, REVIEW_POLICIES, walkthrough } from "./agentic.js";
import { checkAccess, cidIssuer, cidOwners, createCidVerifier, presentedToken, type CidVerifier } from "./cid.js";
import { FixedWindowRateLimiter, apiRateLimitFromEnv } from "./rate-limit.js";
import { actorName, GUEST_TASK_LIMIT_MESSAGE, guestCookie, guestFromCookie, guestTaskLimitFromEnv, startsPaidWork } from "./guest-access.js";
import { Scheduler, scheduleFromRequest } from "./schedules.js";
import { signalFrom, TriggerRouter } from "./triggers.js";
import { PERMISSIONS, type Autonomy, type Permission, type ReviewPolicy, type RunEvent } from "./types.js";
import { requestText } from "./read-capped.js";

const AUTONOMY: Autonomy[] = ["rehearsal", "accompaniment", "autopilot"];

export interface Env {
  ASSETS: Fetcher;
  CONDUCTOR: DurableObjectNamespace<Conductor>;
  BROWSER: BrowserWorker;
  /** Workers AI: the model when no ANTHROPIC_API_KEY / OMNIROUTE_URL / CONDUCTOR_OPENAI_* is set. */
  AI?: AiBinding;
  /** The account-wide Workers AI ledger (conjure-llm's Budget): keeps Workers AI inside its free daily allowance. */
  AI_BUDGET?: DurableObjectNamespace;
  /** Workers AI model id (default DEFAULT_WORKERS_AI_MODEL). */
  CONDUCTOR_WORKERS_AI_MODEL?: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Hyperdrive to the Supabase pooler as the architect_worker login (see supabase/migrations). */
  HYPERDRIVE?: Hyperdrive;
  /** Machine token for scripts and MCP. People sign in with Cumulus ID instead (src/cid.ts). */
  CONDUCTOR_API_TOKEN?: string;
  /** Requests per minute per caller on /v1 (default 600; "off" or 0 disables). Per isolate. */
  CONDUCTOR_RATE_LIMIT_PER_MIN?: string;
  /** Paid work (runs, searches) a guest address may start per hour (default 60, `off` disables). */
  CONDUCTOR_GUEST_TASKS_PER_HOUR?: string;
  /** Who may use the hosted server: Cumulus IDs, usernames, handles or emails, comma separated. */
  CONDUCTOR_CID_OWNERS?: string;
  /** Cumulus://ID issuer (default https://id.cumuluscloud.app/realms/cumulus); a mirror can go here. */
  CID_ISSUER?: string;
  /** Cloud coding: a fine-grained GitHub token (contents + pull requests) and the owner/name repos it may change. */
  GITHUB_TOKEN?: string;
  CONDUCTOR_GITHUB_REPOS?: string;
  /** Signs GitHub's pull_request webhook (Bugbot-style review). Unset: /github/webhook answers 404. */
  GITHUB_WEBHOOK_SECRET?: string;
  /** Rules for /v1/signals as a JSON array (as in conductor.triggers.json). Unset: the built-in ones. */
  CONDUCTOR_TRIGGERS?: string;
  /** R2 bucket architect-downloads: Conductor Desktop builds served at /download. */
  DOWNLOADS?: DownloadBucket;
  /** Per-address limit on the free model at /free/v1 (src/free.ts). */
  FREE_RATE?: RateLimiter;
  /** The central Labyrinth service (Nexus /api/labyrinth). Unset: /api/labyrinth answers 503. */
  LBRNTH_ENDPOINT?: string;
  /** Service binding to lbrnth-host-us (US Labyrinth): relay calls to lbrnth-us.cumuluscloud.app stay inside Cloudflare. */
  LBRNTH_US?: Fetcher;
  /** [HRVST] usage base (https, ending in /v1/usage). Unset: the web app sends no usage. */
  HRVST_USAGE_ENDPOINT?: string;
  /** Central billing Worker (infinitum-revenue) the plan card talks to; default https://infinitum-revenue.infinitumcorp.workers.dev. */
  REVENUE_URL?: string;
  /** "off" turns the free model at /free/v1 off. */
  CONDUCTOR_FREE?: string;
  [key: string]: unknown;
}

/** One limiter per configured limit, kept for the isolate's life (the env is read per request). */
let apiLimiterState: { limit: number; hits: FixedWindowRateLimiter } | undefined;
function apiLimiterFor(value: string | undefined): FixedWindowRateLimiter | undefined {
  const limit = apiRateLimitFromEnv(value);
  if (!limit) return undefined;
  if (!apiLimiterState || apiLimiterState.limit !== limit) apiLimiterState = { limit, hits: new FixedWindowRateLimiter({ limit }) };
  return apiLimiterState.hits;
}

/** The same, per hour, for the paid work a guest starts. */
let guestLimiterState: { limit: number; hits: FixedWindowRateLimiter } | undefined;
function guestLimiterFor(value: string | undefined): FixedWindowRateLimiter | undefined {
  const limit = guestTaskLimitFromEnv(value);
  if (!limit) return undefined;
  if (!guestLimiterState || guestLimiterState.limit !== limit) {
    guestLimiterState = { limit, hits: new FixedWindowRateLimiter({ limit, windowMs: 3_600_000 }) };
  }
  return guestLimiterState.hits;
}

/** Set by the Worker (never taken from the client) to tell the Conductor a request is a guest's. */
const GUEST_HEADER = "x-conductor-caller-guest";
/** Likewise, the Cumulus ID of a signed-in person, so the runs they start are theirs (as on `conductor serve`). */
const CID_HEADER = "x-conductor-caller-cid";

// Request body caps, the same as `conductor serve`.
const MAX_BODY = 1_000_000;
const MAX_RUN_BODY = 25_000_000;

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function sameToken(given: string, token: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(token)),
  ]);
  // Workers extension to SubtleCrypto (not in the DOM typings).
  return (crypto.subtle as unknown as { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean }).timingSafeEqual(a, b);
}

// One route (and its rate limit) per isolate: building one per request would reset the limit each time.
let deepRoute: ReturnType<typeof deepSearchRoute> | undefined;
let searchRoute: ReturnType<typeof searchRoutesFromEnv> | undefined;
let conjureRoute: ReturnType<typeof conjureRoutesFromEnv> | undefined;
let clawRoute: ReturnType<typeof openClawRoutesFromEnv> | undefined;

// One verifier per isolate, so its short cache is shared across requests.
let verifier: { issuer: string; verify: CidVerifier } | undefined;
const cidVerifier = (env: Env): CidVerifier => {
  const issuer = cidIssuer(env);
  if (verifier?.issuer !== issuer) verifier = { issuer, verify: createCidVerifier({ issuer }) };
  return verifier.verify;
};

export default {
  async fetch(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    env = withLegacyEnv(env);
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return json(200, { ok: true, at: new Date().toISOString() });
    // Mixpanel boot from MIXPANEL_PROJECT_TOKEN / MIXPANEL_REGION / MIXPANEL (off until a token is set).
    if (url.pathname === "/mixpanel-boot.js" && req.method === "GET") return mixpanelBootResponse(env as unknown as Record<string, string | undefined>);
    // [HRVST] usage: boot script and the same-origin relay to HRVST_USAGE_ENDPOINT (off when unset).
    if (url.pathname === "/hrvst-boot.js" && req.method === "GET") {
      return new Response(hrvstBoot(env as unknown as Record<string, string | undefined>), {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" },
      });
    }
    if (url.pathname.startsWith(`${USAGE_RELAY}/`)) {
      const relayed = await relayUsage(req, env as unknown as Record<string, string | undefined>);
      if (relayed) return relayed;
    }
    // Bugbot-style review: a signed pull_request webhook starts a review run (posting waits for approval).
    if (url.pathname === WEBHOOK_PATH) {
      return handleGitHubWebhook(req, env, async (goal) => {
        const res = await env.CONDUCTOR.get(env.CONDUCTOR.idFromName("main")).fetch(
          new Request(new URL("/v1/runs", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ goal, autonomy: "accompaniment" }) }),
        );
        return res.ok ? ((await res.json()) as { id?: string }) : undefined;
      });
    }
    const download = await publicDownload(req, env.DOWNLOADS);
    if (download) return download;
    // The free open-weight model that Conductor Desktop and local servers use out of the box.
    const free = await freeModel(req, env, ctx);
    if (free) return free;
    // Labyrinth: explicit, user-chosen saves to the person's private repository, authenticated
    // by their own Cumulus ID bearer (never the product API token). Same relay as `conductor serve`.
    if (url.pathname === "/api/labyrinth") {
      useLabyrinthServiceBinding("lbrnth-us.cumuluscloud.app", env.LBRNTH_US);
      return proxyLabyrinthRequest(req, env.LBRNTH_ENDPOINT, "architect");
    }
    if (url.pathname === "/v1" || url.pathname.startsWith("/v1/")) {
      // People: a Cumulus ID listed in CONDUCTOR_CID_OWNERS. Machines: CONDUCTOR_API_TOKEN.
      // The hosted edition never runs open: neither configured means no API.
      const sentId = req.headers.get("x-conductor-guest") ?? "";
      // The cookie only counts for reads: EventSource and <img> cannot send the header.
      const guestId = sentId || (req.method === "GET" ? guestFromCookie(req.headers.get("cookie")) : "");
      const access = await checkAccess(presentedToken(req.headers.get("authorization"), url), {
        apiToken: env.CONDUCTOR_API_TOKEN,
        owners: cidOwners(env.CONDUCTOR_CID_OWNERS),
        verify: cidVerifier(env),
        tokenMatches: sameToken,
        // Signing in is optional; CONDUCTOR_REQUIRE_SIGNIN=1 brings the gate back. Guests share the per-address rate limit below.
        guest: (env as unknown as Record<string, string | undefined>).CONDUCTOR_REQUIRE_SIGNIN === "1" ? false : { id: guestId },
      });
      if (!access.ok) return json(access.status, { error: access.error });
      const limiter = apiLimiterFor(env.CONDUCTOR_RATE_LIMIT_PER_MIN);
      if (limiter) {
        const key = access.by === "cid" && access.profile?.cid ? `cid:${access.profile.cid}` : `addr:${req.headers.get("cf-connecting-ip") ?? "unknown"}`;
        const decision = limiter.hit(key);
        if (!decision.allowed) {
          return new Response(JSON.stringify({ error: { message: "too many requests; try again shortly" } }), {
            status: 429,
            headers: { "content-type": "application/json; charset=utf-8", "retry-after": String(decision.retryAfterSec) },
          });
        }
      }
      const guest = access.by === "guest" ? access.guestId : undefined;
      // Publishing a public download and tasking the owner's OpenClaw agent are never for guests.
      if (guest && /^\/v1\/(downloads|openclaw)(\/|$)/.test(url.pathname)) return json(401, { error: "Sign in with Cumulus ID." });
      const tasks = guest && startsPaidWork(req.method, url.pathname.split("/").filter(Boolean)) ? guestLimiterFor(env.CONDUCTOR_GUEST_TASKS_PER_HOUR) : undefined;
      // Keyed by address: a guest picks their own id, so a per-id limit would not hold.
      const task = tasks?.hit(req.headers.get("cf-connecting-ip") ?? "unknown");
      if (task && !task.allowed) {
        return new Response(JSON.stringify({ error: { message: GUEST_TASK_LIMIT_MESSAGE } }), {
          status: 429,
          headers: { "content-type": "application/json; charset=utf-8", "retry-after": String(task.retryAfterSec) },
        });
      }
      const upload = await uploadDownload(req, env.DOWNLOADS);
      if (upload) return upload;
      // The add-on routes below read a JSON body whole, so it is capped before they see it.
      let addOn: Request = req;
      if (req.method === "POST" && /^\/v1\/(conjure|openclaw|search)(\/|$)/.test(url.pathname)) {
        const text = await requestText(req, MAX_BODY);
        if (text === null) return json(413, { error: "body too large" });
        addOn = new Request(req.url, { method: "POST", headers: req.headers, body: text });
      }
      // @conjure: POST /v1/conjure { text } starts a live Conjure forecast; GET /v1/conjure/<ticket> follows it.
      conjureRoute ??= conjureRoutesFromEnv(env as unknown as Record<string, string | undefined>, { prefix: "/v1/conjure", source: "conductor" });
      const forecast = await conjureRoute(addOn, { user: "operator" });
      if (forecast) return forecast;
      // @scalvs / @scalus: POST /v1/openclaw { text } hands the task to the SCALVS agent on OpenClaw (off until configured).
      clawRoute ??= openClawRoutesFromEnv(env as unknown as Record<string, string | undefined>, { prefix: "/v1/openclaw", product: "conductor" });
      const claw = await clawRoute(addOn, { user: "operator" });
      if (claw) return claw;
      // DeepSearch: POST /v1/search/deep { query } plans several searches and answers from all of them.
      if (url.pathname === "/v1/search/deep") {
        deepRoute ??= deepSearchRoute(env as unknown as Record<string, string | undefined>);
        const deep = await deepRoute(addOn);
        if (deep) return deep;
      }
      // @search: POST /v1/search { text | query } searches the web and answers with cited sources (off until configured).
      searchRoute ??= searchRoutesFromEnv(env as unknown as Record<string, string | undefined>, { prefix: "/v1/search" });
      const found = await searchRoute(addOn, { user: "operator" });
      if (found) return found;
      const forward = new Request(addOn);
      forward.headers.delete(GUEST_HEADER);
      if (guest) forward.headers.set(GUEST_HEADER, guest);
      forward.headers.delete(CID_HEADER);
      if (access.by === "cid" && access.profile?.cid) forward.headers.set(CID_HEADER, access.profile.cid);
      const answer = await env.CONDUCTOR.get(env.CONDUCTOR.idFromName("main")).fetch(forward);
      if (!guest || !sentId || guest !== `guest:${sentId.toLowerCase()}`) return answer;
      const withCookie = new Response(answer.body, answer);
      withCookie.headers.append("set-cookie", guestCookie(sentId.toLowerCase()));
      return withCookie;
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

/** Owns the one Conductor instance: runs, approvals and the browser all live here. */
export class Conductor extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    // Legacy ARCHITECT_* settings (secrets, vars) keep working after the rename to CONDUCTOR_*.
    super(ctx, withLegacyEnv(env));
  }

  private conductor?: ConductorEngine;
  private running = new Set<Promise<unknown>>();
  private library?: DurableScoreLibrary;
  private scheduleStore?: DurableScheduleStore;
  private scheduler?: Scheduler;

  private get scores(): DurableScoreLibrary {
    return (this.library ??= new DurableScoreLibrary(this.ctx.storage));
  }

  private get schedules(): DurableScheduleStore {
    return (this.scheduleStore ??= new DurableScheduleStore(this.ctx.storage));
  }

  private get arch(): ConductorEngine {
    if (this.conductor) return this.conductor;
    const env = this.env as unknown as Record<string, string | undefined>;
    // Model: an explicit source wins. An empty env is not explicit — modelsFromEnv still
    // names the local OmniRoute default — so the hosted edition keeps the Workers AI binding.
    const configured = hasExplicitModelConfig(env);
    const brain =
      configured || !this.env.AI
        ? brainFromEnv(env, "/")
        : new OpenAICompatBrain({
            baseUrl: WORKERS_AI_BASE_URL,
            model: this.env.CONDUCTOR_WORKERS_AI_MODEL || DEFAULT_WORKERS_AI_MODEL,
            // Langfuse: one span per Workers AI call (metadata only by default); off until LANGFUSE_* keys are set.
            fetch: workersAiFetch(tracedAI(budgetedAI(this.env.AI, this.env.AI_BUDGET), langfuseFromEnv(env, { product: "conductor" }), { waitUntil: (p) => this.ctx.waitUntil(p) })),
            maxTokens: 8_000,
          });
    // Storage: Supabase over Hyperdrive as the limited architect_worker login; else with the
    // service-role key if one is set; else the Durable Object's own storage.
    const store = this.env.HYPERDRIVE
      ? new SupabaseRunStore({
          call: postgresCaller(
            postgres(this.env.HYPERDRIVE.connectionString, { max: 5, fetch_types: false, prepare: false }) as unknown as UnsafeSql,
          ),
        })
      : this.env.SUPABASE_SERVICE_ROLE_KEY
        ? new SupabaseRunStore({ url: this.env.SUPABASE_URL, serviceKey: this.env.SUPABASE_SERVICE_ROLE_KEY })
        : new DurableRunStore(this.ctx.storage);
    this.conductor = new ConductorEngine({
      brain,
      store,
      instruments: [
        new BrowserInstrument({ launch: async () => (await launch(this.env.BROWSER)) as unknown as Browser }),
        new HttpInstrument(),
        new EcosystemInstrument(),
        ...(this.env.GITHUB_TOKEN
          ? [new GitHubInstrument({ token: this.env.GITHUB_TOKEN, repos: (this.env.CONDUCTOR_GITHUB_REPOS ?? "").split(",").map((r) => r.trim()).filter(Boolean) })]
          : []),
      ],
    });
    return this.conductor;
  }

  /** Runs outlive the request that started them; an alarm keeps the object awake until they finish. */
  private background(p: Promise<unknown>) {
    const tracked = p.catch((err) => console.error("[conductor]", err)).finally(() => this.running.delete(tracked));
    this.running.add(tracked);
    void this.ctx.storage.setAlarm(Date.now() + 20_000);
  }

  /**
   * The object's one alarm also drives Autopilot schedules: while any is enabled it wakes once a
   * minute, starts those that are due and sets itself again. Times are UTC on Workers.
   */
  async alarm() {
    let scheduled = true; // if the schedules cannot be read now, look again later
    try {
      const enabled = async () => (await this.schedules.list()).some((s) => s.enabled);
      if (await enabled()) {
        this.scheduler ??= new Scheduler(this.arch, this.scores, this.schedules, undefined, (run) => this.background(this.arch.perform(run)));
        await this.scheduler.tick();
      }
      scheduled = await enabled();
    } catch (err) {
      console.error("[conductor schedule]", err);
    }
    const next = this.running.size ? 20_000 : scheduled ? 60_000 : undefined;
    if (next) await this.ctx.storage.setAlarm(Date.now() + next);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const [, resource, id, action, file] = url.pathname.split("/").filter(Boolean);
    try {
      const a = this.arch;
      // A guest sees and changes only their own runs; another run answers like one that does not exist.
      const guest = req.headers.get(GUEST_HEADER) || undefined;
      const mine = async (runId: string): Promise<boolean> => !guest || (await a.store.load(runId)).owner === guest;
      const requireMine = async (runId: string) => {
        if (!(await mine(runId))) throw new HttpError(404, "run not found");
      };
      const actor = (claimed: unknown) => actorName({ cid: req.headers.get(CID_HEADER) || undefined, guest: Boolean(guest) }, claimed);
      const body = async (limit = MAX_BODY): Promise<Record<string, unknown>> => {
        const text = await requestText(req, limit);
        if (text === null) throw new HttpError(413, "body too large");
        if (!text) return {};
        const parsed = JSON.parse(text) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "body must be a JSON object");
        return parsed as Record<string, unknown>;
      };

      if (resource === "account" && id === "delete" && !action) {
        if (req.method !== "POST") throw new HttpError(405, "POST");
        if ((await body()).confirm !== DELETE_CONFIRMATION) throw new HttpError(400, `confirm must be "${DELETE_CONFIRMATION}"`);
        // Schedules hold the person's inputs and would keep running in their name.
        const cid = req.headers.get(CID_HEADER);
        if (cid) await this.schedules.update((all) => all.filter((s) => s.owner !== cid));
        return json(200, accountDeletionNotice());
      }

      if (resource === "models" && req.method === "GET") return json(200, { ...a.models(), files: false, shell: false, labyrinth: Boolean(this.env.LBRNTH_ENDPOINT), revenueUrl: this.env.REVENUE_URL || undefined });

      if (resource === "runs" && !id) {
        if (req.method === "GET") {
          const limit = listLimit(url.searchParams.get("limit"));
          return json(200, await a.store.list(limit, guest));
        }
        if (req.method === "POST") {
          // Room for attached images.
          const b = await body(MAX_RUN_BODY);
          // Slash commands at the start of the goal (/plan, /fast, /rehearse, /autopilot) set options.
          const parsed = parseGoal(String(b.goal ?? ""));
          const goal = parsed.goal;
          if (!goal) throw new HttpError(400, "goal is required");
          const autonomy = (AUTONOMY.includes(b.autonomy as Autonomy) ? b.autonomy : parsed.autonomy ?? "accompaniment") as Autonomy;
          const review = (REVIEW_POLICIES.includes(b.review as ReviewPolicy) ? b.review : parsed.review) as ReviewPolicy | undefined;
          const hostsIn = (b.hosts ?? {}) as Record<string, unknown>;
          const hosts = { allow: hostList(hostsIn.allow), block: hostList(hostsIn.block) };
          const startOpts = {
            autonomy,
            // The owner keys the run's browser session and records; the operator's token leaves it unset.
            owner: guest ?? (req.headers.get(CID_HEADER) || undefined),
            inputs: stringMap(b.inputs),
            startUrl: b.startUrl ? String(b.startUrl) : undefined,
            permissions: permissionLimit(b.permissions),
            budgetUsd: budget(b.budgetUsd),
            review,
            hosts: hosts.allow || hosts.block ? hosts : undefined,
            knowledge: b.knowledge !== false,
            model: typeof b.model === "string" && b.model ? b.model.slice(0, 200) : undefined,
            images: b.images as PerformOptions["images"],
          };
          // A follow-up continues an earlier run in the same session, carrying its outcome as context.
          if (typeof b.followUp === "string" && b.followUp) await requireMine(b.followUp);
          const run = await (typeof b.followUp === "string" && b.followUp
            ? a.followUp(b.followUp, goal, startOpts)
            : a.start(goal, startOpts)
          ).catch((err: unknown) => {
            if (err instanceof Error && /unknown model|image|images must/.test(err.message)) throw new HttpError(400, err.message);
            throw err;
          });
          if (!b.composeOnly && !a.awaitingPlanReview(run)) this.background(a.perform(run));
          return json(202, run);
        }
      }

      if (resource === "runs" && id) {
        await requireMine(id);
        if (req.method === "GET" && !action) return json(200, await a.store.load(id));
        if (req.method === "GET" && action === "walkthrough") {
          const md = walkthrough(await a.store.load(id));
          return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
        }
        if (req.method === "GET" && action === "events") return this.events(a, id);
        if (req.method === "GET" && action === "evidence" && file) {
          if (!/^[\w.-]+\.png$/.test(file)) throw new HttpError(400, "bad evidence name");
          return new Response((await a.store.getFile(id, `evidence/${file}`)) as unknown as BodyInit, { headers: { "content-type": "image/png" } });
        }
        if (req.method === "POST") {
          const b = await body();
          if (action === "perform") {
            let run = await a.store.load(id);
            if (run.status !== "composed") throw new HttpError(409, `run is ${run.status}`);
            if (a.awaitingPlanReview(run)) run = await a.approvePlan(id, actor(b.by));
            this.background(a.perform(run));
            return json(202, { ok: true });
          }
          if (action === "recover") {
            if (a.isActive(id)) throw new HttpError(409, "run is still performing");
            if (a.awaitingPlanReview(await a.store.load(id))) throw new HttpError(409, "run is waiting for plan review");
            const budgetUsd = budget(b.budgetUsd);
            // Answer once the run is performing again, so the caller does not read its old final status.
            await new Promise<void>((started) => this.background(a.recover(id, { budgetUsd, onStarted: started }).finally(started)));
            return json(202, { ok: true });
          }
          if (action === "encore") {
            const autonomy = AUTONOMY.includes(b.autonomy as Autonomy) ? (b.autonomy as Autonomy) : undefined;
            const limit = permissionLimit(b.permissions);
            this.background(a.encore(id, stringMap(b.inputs) ?? {}, autonomy, budget(b.budgetUsd), limit));
            return json(202, { ok: true });
          }
          if (action === "comments") {
            const text = String(b.text ?? "");
            const target = String(b.target ?? "score");
            try {
              return json(201, await a.comment(id, target, text, actor(b.by)));
            } catch (err) {
              if (err instanceof Error && /required|unknown comment target/.test(err.message)) throw new HttpError(400, err.message);
              throw err;
            }
          }
          if (action === "cancel") {
            a.cancel(id);
            return json(202, { ok: true });
          }
        }
      }

      if (resource === "knowledge" && req.method === "GET") {
        const q = String(url.searchParams.get("q") ?? "").slice(0, 500);
        // Earlier runs' knowledge spans everyone's work.
        return json(200, q && !guest ? await a.knowledge(q) : []);
      }

      if (resource === "approvals") {
        if (req.method === "GET" && !id) {
          const pending = a.pendingApprovals;
          const visible = await Promise.all(pending.map((p) => mine(p.runId)));
          return json(200, pending.filter((_, i) => visible[i]));
        }
        if (req.method === "POST" && id) {
          const b = await body();
          const target = a.pendingApprovals.find((p) => p.id === id);
          if (guest && !(target && (await mine(target.runId)))) throw new HttpError(404, "no pending approval with that id");
          const ok = a.decide(id, { approved: b.approved === true, note: b.note ? String(b.note) : undefined, by: actor(b.by) ?? "api" });
          if (!ok) throw new HttpError(404, "no pending approval with that id");
          return json(200, { ok: true });
        }
      }

      if (resource === "scores") {
        // Saved Scores are shared by the people who were let in; never open to guests.
        if (guest) throw new HttpError(401, "Sign in with Cumulus ID.");
        const library = this.scores;
        if (req.method === "GET" && !id) return json(200, await library.list());
        if (req.method === "GET" && !action) return json(200, await library.get(id!));
        // Above the store's 1 MB, so a package near that limit imports and a larger one gets the store's message.
        if (req.method === "POST" && id === "import" && !action) return json(201, await library.import(await body(2 * MAX_BODY)));
        if (req.method === "POST" && !id) {
          const b = await body();
          if (typeof b.runId !== "string" || !b.runId) throw new HttpError(400, "runId is required");
          const run = await a.store.load(b.runId);
          const saved = await library.save(String(b.name ?? ""), run.score, {
            description: b.description ? String(b.description) : undefined,
            author: b.author ? String(b.author) : undefined,
          });
          return json(201, saved);
        }
        if (req.method === "POST" && id && action === "play") {
          const b = await body();
          const saved = await library.get(id);
          const run = await a.prepare(saved.score, {
            owner: req.headers.get(CID_HEADER) || undefined,
            inputs: stringMap(b.inputs),
            autonomy: AUTONOMY.includes(b.autonomy as Autonomy) ? (b.autonomy as Autonomy) : "accompaniment",
            budgetUsd: budget(b.budgetUsd),
            permissions: permissionLimit(b.permissions),
            source: `score:${id}`,
          });
          this.background(a.perform(run));
          return json(202, run);
        }
        if (req.method === "DELETE" && id && !action) {
          await library.remove(id);
          return json(200, { ok: true });
        }
      }

      if (resource === "signals" && id && !action && req.method === "POST") {
        // A signal starts a run with the permissions of its rule; never for guests.
        if (guest) throw new HttpError(401, "Sign in with Cumulus ID.");
        const signal = signalFrom(id, await body());
        const match = TriggerRouter.fromJson(this.env.CONDUCTOR_TRIGGERS).match(signal);
        if (!match) return json(202, { accepted: true, started: false, reason: "no trigger rule matches" });
        const run = await a.start(match.goal, {
          autonomy: match.autonomy ?? "accompaniment",
          permissions: match.permissions,
          startUrl: match.startUrl,
          trigger: signal,
          owner: req.headers.get(CID_HEADER) || undefined,
        });
        this.background(a.perform(run));
        return json(202, { accepted: true, started: true, runId: run.id });
      }

      if (resource === "schedules") {
        // Schedules start runs unattended; never for guests.
        if (guest) throw new HttpError(401, "Sign in with Cumulus ID.");
        if (req.method === "GET" && !id) return json(200, await this.schedules.list());
        if (req.method === "POST" && !id) {
          const b = await body();
          const s = scheduleFromRequest(b, { owner: req.headers.get(CID_HEADER) || undefined, budgetUsd: budget(b.budgetUsd) });
          await this.scores.get(s.score); // must exist
          await this.schedules.upsert(s);
          await this.ctx.storage.setAlarm(Date.now() + 1_000);
          return json(201, s);
        }
        if (req.method === "DELETE" && id && !action) {
          await this.schedules.remove(id);
          return json(200, { ok: true });
        }
      }
      throw new HttpError(404, "not found");
    } catch (err) {
      const status =
        err instanceof HttpError ? err.status
        : err instanceof SyntaxError || err instanceof InputError || (err as Error)?.name === "ZodError" ? 400
        : err instanceof NotFoundError || /not found/i.test((err as Error)?.message ?? "") ? 404
        : 500;
      if (status === 500) console.error("[conductor]", err);
      let message = err instanceof Error ? err.message : String(err);
      if (/authentication method|api[_ ]?key|401/i.test(message) && status === 500) {
        message = "No AI model is configured on the server. Set ANTHROPIC_API_KEY (or OMNIROUTE_URL) as a Worker secret.";
      }
      return json(status, { error: message });
    }
  }

  /** Server-sent events: the stored log, then live events until the client goes away. */
  private async events(a: ConductorEngine, runId: string): Promise<Response> {
    await a.store.load(runId);
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const enc = new TextEncoder();
    const send = (ev: RunEvent) => {
      if (!open) return;
      writer.write(enc.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)).catch(() => stop());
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
    a.on("event", listener);
    const ping = setInterval(() => writer.write(enc.encode(": ping\n\n")).catch(() => stop()), 20_000);
    const stop = () => {
      open = false;
      clearInterval(ping);
      a.off("event", listener);
    };
    try {
      for (const ev of await a.store.events(runId)) {
        // The same event may sit in both the snapshot and the buffer; deliver it exactly once.
        const key = eventKey(ev);
        const i = buffered.findIndex((b) => eventKey(b) === key);
        if (i >= 0) buffered.splice(i, 1);
        send(ev);
      }
      live = true;
      for (const ev of buffered.splice(0)) send(ev);
      // Tells a reader the stored log is over: a final status seen before this may be an earlier attempt's.
      writer.write(enc.encode(": replayed\n\n")).catch(() => stop());
    } catch (err) {
      stop();
      throw err;
    }
    return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }
}

/**
 * Identifies an event across the live feed and the stored log. Postgres hands the timestamp back as
 * "+00:00" rather than "Z" and jsonb reorders object keys, so neither can be compared as text.
 */
function eventKey(ev: RunEvent): string {
  const sorted = (_k: string, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v;
  return `${ev.type}|${Date.parse(ev.at)}|${JSON.stringify(ev.data, sorted)}`;
}

function stringMap(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object") return undefined;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, String(x)]));
}

function budget(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, "budgetUsd must be a positive number");
  return n;
}
