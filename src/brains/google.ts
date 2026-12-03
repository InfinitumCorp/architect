/**
 * Google AI Studio free tier (Gemini API, plain key, NOT Vertex AI) with "auto/best" model choice.
 *
 * The model list is fetched on first use (cached ~6 h) and ranked:
 *   best (smart tier): newest Pro, then newest Flash, then Gemma (largest first)
 *   auto (fast tier):  newest Flash-Lite, then newest Flash, then Gemma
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

export const GEMINI_OPENAI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
export const STATIC_FALLBACK = ["gemini-flash-latest", "gemini-flash-lite-latest"];
const LIST_TTL_MS = 6 * 3_600_000;
const GEO_COOLDOWN_MS = 3_600_000;
const DEFAULT_COOLDOWN_MS = 60_000;

export type Pick = "best" | "auto";
export interface GeminiModelInfo {
  name?: string;
  supportedGenerationMethods?: string[];
}

const EXCLUDED = /embed|tts|image|imagen|audio|live|robotics|computer-use|aqa|veo|learnlm|vision-only|transcribe/i;
const NUM = "(\\d+(?:\\.\\d+)?)";
const FAMILIES: Array<{ family: "pro" | "flash-lite" | "flash" | "gemma"; re: RegExp }> = [
  { family: "pro", re: new RegExp(`^gemini-${NUM}-pro`) },
  { family: "flash-lite", re: new RegExp(`^gemini-${NUM}-flash-lite`) },
  { family: "flash", re: new RegExp(`^gemini-${NUM}-flash(?!-lite)`) },
  { family: "gemma", re: new RegExp(`^gemma-${NUM}`) },
];
const ALIASES: Array<{ family: "pro" | "flash-lite" | "flash"; id: string }> = [
  { family: "pro", id: "gemini-pro-latest" },
  { family: "flash-lite", id: "gemini-flash-lite-latest" },
  { family: "flash", id: "gemini-flash-latest" },
];

export interface Ranked {
  id: string;
  family: "pro" | "flash-lite" | "flash" | "gemma";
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

function byFamily(models: Ranked[], family: Ranked["family"]): string[] {
  return models
    .filter((m) => m.family === family)
    .sort((a, b) => b.version - a.version || Number(b.stable) - Number(a.stable) || b.size - a.size)
    .map((m) => m.id);
}

/** Ranked model ids for a pick. Static "-latest" aliases come last so a missing list still works. */
export function rankModels(models: Ranked[], pick: Pick): string[] {
  const order: Ranked["family"][] = pick === "best" ? ["pro", "flash", "gemma"] : ["flash-lite", "flash", "gemma"];
  const ids = order.flatMap((f) => byFamily(models, f));
  const aliases = ALIASES.filter((a) => order.includes(a.family)).map((a) => a.id);
  return [...new Set([...ids, ...aliases])];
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
      return ids.map((id) => ({ id, family: /lite/.test(id) ? "flash-lite" : /pro/.test(id) ? "pro" : /gemma/.test(id) ? "gemma" : "flash", version: 0, size: 0, stable: true }) as Ranked);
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
    return pick === "best" ? "gemini-pro-latest" : "gemini-flash-lite-latest";
  }

  /** A one-model brain; remembers Retry-After from 429/503 answers so the cooldown honours it. */
  brainFor(id: string): { brain: Brain; retryAfterMs: () => number | undefined } {
    let retryAfter: number | undefined;
    const f: typeof fetch = async (input, init) => {
      const res = await this.f(input, init);
      const h = Number(res.headers.get("retry-after"));
      retryAfter = Number.isFinite(h) && h > 0 ? h * 1000 : undefined;
      return res;
    };
    const brain = new OpenAICompatBrain({ baseUrl: GEMINI_OPENAI_BASE, model: id, apiKey: this.opts.apiKey, fetch: f, timeoutMs: 90_000 });
    return { brain, retryAfterMs: () => retryAfter };
  }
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

  private async run<T extends { model?: string }>(call: (b: Brain) => Promise<T>): Promise<T> {
    if (this.pool.geoBlocked) throw new ModelCallError("google: Gemini API is not available from this location (cooling down 1 h)", 400);
    const failures: string[] = [];
    // Models cooling down are skipped; when none is left Google fails fast and the router moves on.
    for (const id of (await this.pool.order(this.pick)).filter((x) => this.pool.healthy(x))) {
      if (this.pool.geoBlocked) break;
      const { brain, retryAfterMs } = this.pool.brainFor(id);
      try {
        return await call(brain);
      } catch (err) {
        if (err instanceof Error && (err.name === "AbortError" || /cancelled/i.test(err.message))) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        failures.push(msg);
        if (isGeoBlock(err)) {
          this.pool.blockGeo();
          break;
        }
        this.pool.cool(id, retryAfterMs() ?? DEFAULT_COOLDOWN_MS);
      }
    }
    throw new ModelCallError(`google: every Google model failed (${failures.join("; ").slice(0, 400) || "all cooling down"})`);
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
