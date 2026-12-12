/** Turn AI_PROVIDERS_JSON entries into router candidates (openai, anthropic and gemini kinds). */
import type { Brain, ComposeResult, TurnRequest, TurnResult } from "../brain.js";
import { AnthropicCompatBrain } from "./anthropic-compat.js";
import { GoogleBrain, googlePoolFromEnv } from "./google.js";
import { ModelCallError, OpenAICompatBrain } from "./openai.js";
import { loadProviders, type ProviderEntry } from "./providers-schema.js";
import { chargeError, pricedUsage, spentBy, sumUsage, type TurnUsage } from "../usage.js";
import type { Candidate, Tier } from "./router.js";

export const DEFAULT_CUSTOM_PRIORITY = 50;
const COOLDOWN_MS = 60_000;
const NOT_CHAT = /embed|tts|image|imagen|audio|whisper|transcribe|moderation|rerank|dall-e|vision-only|speech|video|realtime|live/i;
const SMALL = /mini|small|flash|lite|haiku|instant|nano|\b[1-9]b\b|\b[1-3]\db\b/i;

/** Walks a list of model ids (fixed or discovered) with per-model cooldowns; throws when all failed. */
export class MultiModelBrain implements Brain {
  private down = new Map<string, number>();
  private found?: { at: number; ids: string[] };
  constructor(
    private label: string,
    private ids: string[] | (() => Promise<string[]>),
    private make: (model: string) => Brain,
    private now: () => number = Date.now,
  ) {}

  get model(): string {
    return Array.isArray(this.ids) ? (this.ids[0] ?? this.label) : (this.found?.ids[0] ?? `${this.label}/auto`);
  }

  private async order(): Promise<string[]> {
    if (Array.isArray(this.ids)) return this.ids;
    if (!this.found || this.now() - this.found.at > 6 * 3_600_000) {
      try {
        this.found = { at: this.now(), ids: (await this.ids()).filter((id) => !NOT_CHAT.test(id)).slice(0, 8) };
      } catch (err) {
        if (!this.found) throw new ModelCallError(`${this.label}: could not list models (${err instanceof Error ? err.message : err})`);
      }
    }
    return this.found!.ids;
  }

  private async run<T extends { model?: string; usage?: TurnUsage }>(call: (b: Brain) => Promise<T>): Promise<T> {
    const failures: string[] = [];
    // What models that then failed had already spent: billed with the answer, or with the final error.
    let lost: TurnUsage | undefined;
    const ids = await this.order();
    const ready = ids.filter((m) => (this.down.get(m) ?? 0) <= this.now());
    // With every model cooling down, try the one due back first: otherwise the router's retry after
    // a single rate limit would fail without sending anything.
    const due = [...ids].sort((a, b) => (this.down.get(a) ?? 0) - (this.down.get(b) ?? 0)).slice(0, 1);
    for (const id of ready.length ? ready : due) {
      try {
        const out = await call(this.make(id));
        if (!lost) return out;
        const model = out.model ?? id;
        return { ...out, model, usage: out.usage ? sumUsage(lost, pricedUsage(out.usage, model)) : lost };
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw chargeError(err, lost);
        const spent = spentBy(err);
        if (spent) lost = sumUsage(lost, pricedUsage(spent, id));
        failures.push(err instanceof Error ? err.message : String(err));
        this.down.set(id, this.now() + COOLDOWN_MS);
      }
    }
    throw chargeError(new ModelCallError(`${this.label}: every model failed (${failures.join("; ").slice(0, 400) || "all cooling down"})`), lost);
  }

  compose(system: string, prompt: string): Promise<ComposeResult> {
    return this.run((b) => b.compose(system, prompt));
  }
  turn(req: TurnRequest): Promise<TurnResult> {
    return this.run((b) => b.turn(req));
  }
}

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** Ids for a pick: the configured list, or discovery through GET /models ("auto"). */
function idsFor(e: ProviderEntry, pick: "smart" | "fast", env: Env, f?: Fetch): string[] | (() => Promise<string[]>) {
  const want = e[pick] ?? (pick === "fast" ? e.smart : e.fast);
  if (Array.isArray(want)) return want;
  return async () => {
    const key = e.apiKeyEnv ? env[e.apiKeyEnv] : undefined;
    const all =
      e.kind === "anthropic"
        ? await new AnthropicCompatBrain({ baseUrl: e.baseUrl!, model: "-", apiKey: key, headers: e.headers, fetch: f }).list()
        : await listOpenAI(e, key, f);
    return pick === "fast" ? [...all.filter((m) => SMALL.test(m)), ...all.filter((m) => !SMALL.test(m))] : all;
  };
}

async function listOpenAI(e: ProviderEntry, key: string | undefined, f: Fetch = fetch): Promise<string[]> {
  const res = await f(`${e.baseUrl!.replace(/\/$/, "")}/models`, {
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...e.headers },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data?: Array<{ id?: string }> }).data?.map((m) => m.id ?? "").filter(Boolean) ?? [];
}

function brainFor(e: ProviderEntry, env: Env, f?: Fetch): (model: string) => Brain {
  const apiKey = e.apiKeyEnv ? env[e.apiKeyEnv] : undefined;
  if (e.kind === "anthropic") return (model) => new AnthropicCompatBrain({ baseUrl: e.baseUrl!, model, apiKey, headers: e.headers, fetch: f });
  return (model) => new OpenAICompatBrain({ baseUrl: e.baseUrl!, model, apiKey, headers: e.headers, vision: e.vision, fetch: f });
}

/** Router candidates for one entry. A provider whose key env var is empty is left out (it cannot answer). */
export function candidatesForProvider(e: ProviderEntry, env: Env, f?: Fetch): Candidate[] {
  if (e.apiKeyEnv && !env[e.apiKeyEnv]?.trim()) return [];
  const priority = e.priority ?? DEFAULT_CUSTOM_PRIORITY;
  const cost = e.cost ?? 0;
  if (e.kind === "gemini") {
    const smart = Array.isArray(e.smart) ? e.smart[0] : undefined;
    const fast = Array.isArray(e.fast) ? e.fast[0] : undefined;
    const pool = googlePoolFromEnv({ GEMINI_API_KEY: env[e.apiKeyEnv!], GEMINI_SMART_MODEL: smart, GEMINI_FAST_MODEL: fast }, f);
    if (!pool) return [];
    return ([["best", "strong"], ["auto", "balanced"], ["auto", "fast"]] as const).map(([pick, tier]) => ({
      id: `${e.name}/${pick}#${tier}`, tier, priority, cost, brain: new GoogleBrain(pool, pick),
    }));
  }
  const make = brainFor(e, env, f);
  const tiers: Array<[Tier, "smart" | "fast"]> = [["strong", "smart"], ["balanced", "smart"], ["fast", "fast"]];
  return tiers
    .map(([tier, pick]) => ({ id: `${e.name}#${tier}`, tier, priority, cost, brain: new MultiModelBrain(e.name, idsFor(e, pick, env, f), make) }));
}

/** All custom candidates from the environment. Bad entries were already dropped with one warning each. */
export function customCandidates(env: Env, warn: (m: string) => void = (m) => console.warn(`[architect] ${m}`), f?: Fetch): Candidate[] {
  const { entries, warnings } = loadProviders(env);
  warnings.forEach(warn);
  return entries.flatMap((e) => {
    try {
      return candidatesForProvider(e, env, f);
    } catch {
      warn(`provider ${e.name}: could not be set up. Skipped`);
      return [];
    }
  });
}
