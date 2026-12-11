/**
 * Google AI Studio free tier (Gemini API, plain key, NOT Vertex AI) with "auto/best" model choice.
 *
 * The model list is fetched on first use (cached ~6 h) and ranked:
 *   best (smart tier): gemini-4-*, Flash, Pro, gemma-4-31b, Flash-Lite, other Gemma
 *   auto (fast tier):  Flash-Lite, flash-lite-latest, small Gemma, big Gemma, then Flash
 * A 429 with zero quota (Pro on the free plan) cools that model for 24 h; 503 "high demand" for ~60 s.
 * A model that rate-limits (429), is gone (403/404), fails (5xx) or times out is cooled down and the
 * next ranked Google model is tried. When Google has nothing left the router falls through to the
 * product's other providers. Free-tier quota is per Google project, so failover must be quick.
 *
 * The Gemini API does not serve every country. A "User location is not supported" answer cools the
 * whole Google host for an hour; it is never routed around.
 *
 * The free tier lets Google use prompts to improve its products: never send secrets or end-to-end
 * encrypted content through this provider. Key: GEMINI_API_KEY (or GOOGLE_API_KEY), server-side only.
 */
import type { Brain, ComposeResult, TurnRequest, TurnResult } from "../brain.js";
import { ModelCallError, OpenAICompatBrain } from "./openai.js";
import { chargeError, pricedUsage, spentBy, sumUsage, type TurnUsage } from "../usage.js";

export const GEMINI_OPENAI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
export const STATIC_FALLBACK = ["gemini-flash-latest", "gemini-flash-lite-latest"];
const LIST_TTL_MS = 6 * 3_600_000;
const GEO_COOLDOWN_MS = 3_600_000;
const DEFAULT_COOLDOWN_MS = 60_000;
/** A zero-quota 429 means this model has no free-tier quota at all (Pro on the free plan). */
const NO_QUOTA_COOLDOWN_MS = 24 * 3_600_000;
// Only an explicit zero limit: Google's ordinary per-minute 429 also says "check your plan and billing".
const ZERO_QUOTA = /limit:\s*0\b|"limit"\s*:\s*0\b/i;

/** How long a failed model sits out: a day with no quota, else Retry-After, else a minute (503 "high demand"). */
export function cooldownFor(err: unknown, retryAfterMs?: number): number {
  const status = err instanceof ModelCallError ? err.status : undefined;
  if (status === 429 && err instanceof Error && ZERO_QUOTA.test(err.message)) return NO_QUOTA_COOLDOWN_MS;
  return retryAfterMs ?? DEFAULT_COOLDOWN_MS;
}

/** Gemma answers start with a <thought>...</thought> block; drop it (and <think>) from the reply. */
export function stripThought(text: string): string {
  return text.replace(/^\s*<(thought|think)>[\s\S]*?<\/(?:thought|think)>\s*/i, "");
}

/** Streaming form of stripThought: feed chunks, get the visible text; buffers until the closing tag. */
export class ThoughtStripper {
  private buf = "";
  private state: "start" | "inside" | "out" = "start";
  push(chunk: string): string {
    if (this.state === "out") return chunk;
    this.buf += chunk;
    if (this.state === "start") {
      const t = this.buf.trimStart();
      if (!t) return "";
      const open = /^<(thought|think)>/i.exec(t);
      if (!open) {
        if ("<thought>".startsWith(t.toLowerCase()) || "<think>".startsWith(t.toLowerCase())) return ""; // might still become a tag
        return this.release();
      }
      this.state = "inside";
    }
    const m = /<\/(thought|think)>\s*/i.exec(this.buf);
    if (!m) return "";
    const rest = this.buf.slice(m.index + m[0].length);
    this.buf = "";
    this.state = "out";
    return rest;
  }
  /** Stream ended: whatever is still buffered (an unclosed thought is dropped). */
  end(): string {
    return this.state === "inside" ? "" : this.release();
  }
  private release(): string {
    const out = this.buf;
    this.buf = "";
    this.state = "out";
    return out;
  }
}

export type Pick = "best" | "auto";
export interface GeminiModelInfo {
  name?: string;
  supportedGenerationMethods?: string[];
}

const EXCLUDED =
  /embed|tts|image|imagen|nano-banana|lyria|omni|audio|live|robotics|computer-use|antigravity|deep-research|customtools|transcribe|aqa|veo|learnlm|vision-only/i;
const NUM = "(\\d+(?:\\.\\d+)?)";
type Family = "gemini4" | "pro" | "flash-lite" | "flash" | "gemma";
const FAMILIES: Array<{ family: Family; re: RegExp }> = [
  { family: "gemini4", re: /^gemini-(4)-(?:argon|carbon|hydrogen|neon)/ },
  { family: "pro", re: new RegExp(`^gemini-${NUM}-pro`) },
  { family: "flash-lite", re: new RegExp(`^gemini-${NUM}-flash-lite`) },
  { family: "flash", re: new RegExp(`^gemini-${NUM}-flash(?!-lite)`) },
  { family: "gemma", re: new RegExp(`^gemma-${NUM}`) },
];
const ALIAS: Partial<Record<Family, string>> = { pro: "gemini-pro-latest", "flash-lite": "gemini-flash-lite-latest", flash: "gemini-flash-latest" };

export interface Ranked {
  id: string;
  family: Family;
  version: number;
  size: number;
  stable: boolean;
}

/** Keep chat-capable models and parse family, version, size and stability from the id. */
export function parseModels(list: GeminiModelInfo[]): Ranked[] {
  const out = new Map<string, Ranked>();
  for (const m of list) {
    const id = (m.name ?? "").replace(/^models\//, "");
    if (!id || EXCLUDED.test(id)) continue;
    if (m.supportedGenerationMethods && !m.supportedGenerationMethods.includes("generateContent")) continue;
    const fam = FAMILIES.find((f) => f.re.test(id));
    if (!fam) continue;
    const version = Number(fam.re.exec(id)![1]);
    const size = Number(/-(\d+)b\b/i.exec(id)?.[1] ?? 0);
    out.set(id, { id, family: fam.family, version, size, stable: !/preview|exp|-\d{2}-\d{2}$|-\d{3,}$/i.test(id) });
  }
  return [...out.values()];
}

/** Newest version first, stable before preview, then by size (largest first unless smallFirst). */
function byFamily(models: Ranked[], family: Family, smallFirst = false): string[] {
  const dir = smallFirst ? -1 : 1;
  const ids = models
    .filter((m) => m.family === family)
    .sort((a, b) => b.version - a.version || Number(b.stable) - Number(a.stable) || dir * (b.size - a.size) || a.id.localeCompare(b.id))
    .map((m) => m.id);
  const alias = ALIAS[family];
  return alias ? [...ids, alias] : ids;
}

/**
 * Ranked model ids for a pick; the static "-latest" aliases ride along so a missing list still works.
 *   best: gemini-4-*, Flash, Pro, biggest Gemma, Flash-Lite, other Gemma
 *   auto: Flash-Lite, Gemma (small first), Flash
 */
export function rankModels(models: Ranked[], pick: Pick): string[] {
  const gemmaBig = byFamily(models, "gemma");
  const gemmaSmall = byFamily(models, "gemma", true);
  const order =
    pick === "best"
      ? [byFamily(models, "gemini4"), byFamily(models, "flash"), byFamily(models, "pro"), gemmaBig.slice(0, 1), byFamily(models, "flash-lite"), gemmaBig.slice(1)]
      : [byFamily(models, "flash-lite"), gemmaSmall, byFamily(models, "flash")];
  return [...new Set(order.flat())];
}

export interface GooglePoolOptions {
  apiKey: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** GEMINI_SMART_MODEL / GEMINI_FAST_MODEL: tried first for that pick. */
  smartModel?: string;
  fastModel?: string;
  /** GEMINI_MODELS_JSON: ids to use when the list call fails. */
  fallbackModels?: string[];
}

/** Shared by every Google brain in a process: one model list, one set of cooldowns, one quota. */
export class GooglePool {
  private list?: { at: number; models: Ranked[] };
  private down = new Map<string, number>();
  private geoUntil = 0;
  private f: typeof fetch;
  private now: () => number;

  constructor(readonly opts: GooglePoolOptions) {
    this.f = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  get geoBlocked(): boolean {
    return this.geoUntil > this.now();
  }
  blockGeo(): void {
    this.geoUntil = this.now() + GEO_COOLDOWN_MS;
  }
  cool(id: string, ms: number): void {
    this.down.set(id, this.now() + ms);
  }
  healthy(id: string): boolean {
    return (this.down.get(id) ?? 0) <= this.now();
  }

  private async models(): Promise<Ranked[]> {
    if (this.list && this.now() - this.list.at < LIST_TTL_MS) return this.list.models;
    try {
      const res = await this.f(`${GEMINI_MODELS_URL}?pageSize=200`, { headers: { "x-goog-api-key": this.opts.apiKey }, signal: AbortSignal.timeout(10_000) });
      const text = await res.text();
      if (res.status === 400 && /location is not supported/i.test(text)) this.blockGeo();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const models = parseModels((JSON.parse(text) as { models?: GeminiModelInfo[] }).models ?? []);
      if (!models.length) throw new Error("no chat models listed");
      this.list = { at: this.now(), models };
      return models;
    } catch {
      // Keep a stale list if we have one; otherwise the configured or static fallback.
      if (this.list) return this.list.models;
      const ids = this.opts.fallbackModels?.length ? this.opts.fallbackModels : STATIC_FALLBACK;
      return ids.map((id) => ({ id, family: /gemini-4-/.test(id) ? "gemini4" : /lite/.test(id) ? "flash-lite" : /pro/.test(id) ? "pro" : /gemma/.test(id) ? "gemma" : "flash", version: 0, size: 0, stable: true }) as Ranked);
    }
  }

  /** Ranked ids for a pick (pinned model first), healthy ones before cooling-down ones. */
  async order(pick: Pick): Promise<string[]> {
    const pinned = pick === "best" ? this.opts.smartModel : this.opts.fastModel;
    const ranked = rankModels(await this.models(), pick);
    const all = [...new Set([...(pinned ? [pinned] : []), ...ranked])];
    return [...all.filter((id) => this.healthy(id)), ...all.filter((id) => !this.healthy(id))];
  }

  /** The best guess at a model id before any call (used for estimates). */
  peek(pick: Pick): string {
    const pinned = pick === "best" ? this.opts.smartModel : this.opts.fastModel;
    if (pinned) return pinned;
    if (this.list) return rankModels(this.list.models, pick)[0] ?? STATIC_FALLBACK[0]!;
    return pick === "best" ? "gemini-flash-latest" : "gemini-flash-lite-latest";
  }

  /** A one-model brain; remembers Retry-After from 429/503 answers so the cooldown honours it. */
  brainFor(id: string): { brain: Brain; retryAfterMs: () => number | undefined } {
    let retryAfter: number | undefined;
    const f: typeof fetch = async (input, init) => {
      const res = await this.f(input, init);
      const h = Number(res.headers.get("retry-after"));
      retryAfter = Number.isFinite(h) && h > 0 ? h * 1000 : undefined;
      return res.ok ? await withoutThought(res) : res;
    };
    const brain = new OpenAICompatBrain({ baseUrl: GEMINI_OPENAI_BASE, model: id, apiKey: this.opts.apiKey, fetch: f, timeoutMs: 90_000 });
    return { brain, retryAfterMs: () => retryAfter };
  }
}

/** Rewrite a JSON chat answer so no choice starts with a thought block. Other bodies pass through. */
async function withoutThought(res: Response): Promise<Response> {
  if (!/json/i.test(res.headers.get("content-type") ?? "")) return res;
  const text = await res.text();
  let out = text;
  try {
    const body = JSON.parse(text) as { choices?: Array<{ message?: { content?: unknown } }> };
    for (const c of body.choices ?? []) if (typeof c.message?.content === "string") c.message.content = stripThought(c.message.content);
    out = JSON.stringify(body);
  } catch {
    /* not JSON: leave it */
  }
  return new Response(out, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** True when Google answered that this country is not served. Never routed around; just failed over. */
export function isGeoBlock(err: unknown): boolean {
  return err instanceof Error && /location is not supported/i.test(err.message);
}

/** One Router candidate: walks the ranked Google models and throws only when all of them failed. */
export class GoogleBrain implements Brain {
  constructor(
    private pool: GooglePool,
    readonly pick: Pick,
  ) {}

  get model(): string {
    return this.pool.peek(this.pick);
  }

  private async run<T extends { model?: string; usage?: TurnUsage }>(call: (b: Brain) => Promise<T>): Promise<T> {
    if (this.pool.geoBlocked) throw new ModelCallError("google: Gemini API is not available from this location (cooling down 1 h)", 400);
    const failures: string[] = [];
    // What models that failed had already spent: billed with whichever call finally answers.
    let lost: TurnUsage | undefined;
    // Models cooling down are skipped; when none is left Google fails fast and the router moves on.
    for (const id of (await this.pool.order(this.pick)).filter((x) => this.pool.healthy(x))) {
      if (this.pool.geoBlocked) break;
      const { brain, retryAfterMs } = this.pool.brainFor(id);
      try {
        const out = await call(brain);
        return lost ? { ...out, usage: out.usage ? sumUsage(lost, pricedUsage(out.usage, out.model ?? id)) : lost } : out;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw chargeError(err, lost);
        const spent = spentBy(err);
        if (spent) lost = sumUsage(lost, pricedUsage(spent, id));
        const msg = err instanceof Error ? err.message : String(err);
        failures.push(msg);
        if (isGeoBlock(err)) {
          this.pool.blockGeo();
          break;
        }
        this.pool.cool(id, cooldownFor(err, retryAfterMs()));
      }
    }
    throw chargeError(new ModelCallError(`google: every Google model failed (${failures.join("; ").slice(0, 400) || "all cooling down"})`), lost);
  }

  compose(system: string, prompt: string): Promise<ComposeResult> {
    return this.run((b) => b.compose(system, prompt));
  }
  turn(req: TurnRequest): Promise<TurnResult> {
    return this.run((b) => b.turn(req));
  }
}

/** The Google key: GEMINI_API_KEY, or GOOGLE_API_KEY. Absent means the provider is absent. */
export function googleKey(env: Record<string, string | undefined>): string | undefined {
  return env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || undefined;
}

export function googlePoolFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): GooglePool | undefined {
  const apiKey = googleKey(env);
  if (!apiKey || env.ARCHITECT_GOOGLE === "off") return undefined;
  let fallbackModels: string[] | undefined;
  try {
    const parsed: unknown = env.GEMINI_MODELS_JSON ? JSON.parse(env.GEMINI_MODELS_JSON) : undefined;
    if (Array.isArray(parsed)) fallbackModels = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    /* ignore a malformed fallback list */
  }
  return new GooglePool({ apiKey, fetch: fetchImpl, smartModel: env.GEMINI_SMART_MODEL || undefined, fastModel: env.GEMINI_FAST_MODEL || undefined, fallbackModels });
}
