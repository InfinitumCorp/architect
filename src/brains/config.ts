/**
 * Choose the brain from configuration.
 *
 * Architect runs on open-weight models by default, through OmniRoute, with open-model
 * backups when they are configured. Nothing proprietary is used unless the models file
 * names it explicitly.
 *
 *   architect.models.json  – explicit model list and routing policy (see architect.models.example.json)
 *   OMNIROUTE_URL       – OmniRoute gateway; default http://localhost:20128/v1, model "auto"
 *   CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_TOKEN – backup: Cloudflare Workers AI open models
 *   GEMINI_API_KEY      – Google AI Studio free tier (theinfinitumcorp@gmail.com project), auto/best model choice, tried FIRST
 *                         (also GOOGLE_API_KEY; GEMINI_SMART_MODEL / GEMINI_FAST_MODEL pin one; ARCHITECT_GOOGLE=off disables)
 *   GROQ_API_KEY        – backup: Groq open models (gpt-oss, Qwen3)
 *   ARCHITECT_OPENAI_BASE_URL + ARCHITECT_OPENAI_MODEL – any other OpenAI-compatible endpoint (self-hosted vLLM, Ollama)
 *   ARCHITECT_BRAIN        – "anthropic" forces the single Claude brain (opt-in only); "auto" is the default router
 *   (nothing set)       – the free open-weight model at rchtch.app/free/v1, no key needed
 *                         (ARCHITECT_FREE_URL to point elsewhere, ARCHITECT_FREE=off to turn it off)
 *
 * Secrets never live in the models file: entries name the env var that holds the key (apiKeyEnv).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AnthropicBrain, type Brain } from "../brain.js";
import { FREE_BASE_URL } from "../free.js";
import { readDetectedCacheSync } from "./detect.js";
import { GoogleBrain, googleKey, googlePoolFromEnv } from "./google.js";
import { OpenAICompatBrain } from "./openai.js";
import { candidatesForProvider, customCandidates } from "./providers.js";
import { DEFAULT_POLICY, RouterBrain, type Candidate } from "./router.js";

const Tier = z.enum(["fast", "balanced", "strong"]);

const ModelEntry = z.discriminatedUnion("provider", [
  z
    .object({
      provider: z.literal("anthropic"),
      id: z.string().optional(),
      model: z.string(),
      tier: Tier,
      cost: z.number().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      provider: z.literal("openai"),
      id: z.string().optional(),
      baseUrl: z.string().url(),
      model: z.string(),
      tier: Tier,
      apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).optional(),
      vision: z.boolean().optional(),
      price: z.tuple([z.number().nonnegative(), z.number().nonnegative()]).optional(),
      cost: z.number().nonnegative().optional(),
      headers: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
  // Google AI Studio free tier: the model is discovered and ranked at first use ("best" or "auto").
  z
    .object({ provider: z.literal("google"), id: z.string().optional(), tier: Tier, pick: z.enum(["best", "auto"]).optional(), apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).optional() })
    .strict(),
]);

export const ModelsFileSchema = z
  .object({
    models: z.array(ModelEntry).min(1),
    policy: z
      .object({
        plan: Tier,
        verify: Tier,
        act: Tier,
        escalateAfterErrors: z.number().int().positive(),
        longContextChars: z.number().int().positive(),
        cooldownMs: z.number().int().nonnegative(),
        retryDelaysMs: z.array(z.number().int().nonnegative().max(60_000)).max(5),
      })
      .partial()
      .optional(),
  })
  .strict();
export type ModelsFile = z.infer<typeof ModelsFileSchema>;

type Env = Record<string, string | undefined>;

export function candidatesFrom(file: ModelsFile, env: Env = process.env): Candidate[] {
  const pool = googlePoolFromEnv(env);
  return file.models.flatMap((m): Candidate[] => {
    if (m.provider === "google") {
      // No key means no Google provider. A named key var may hold the key instead of GEMINI_API_KEY.
      // The named key only: an unset one must not fall back to GOOGLE_API_KEY, a different account's key.
      const p = m.apiKeyEnv ? googlePoolFromEnv({ ...env, GEMINI_API_KEY: env[m.apiKeyEnv], GOOGLE_API_KEY: undefined }) : pool;
      if (!p) return [];
      const pick = m.pick ?? (m.tier === "strong" ? "best" : "auto");
      return [{ id: m.id ?? `google/${pick}#${m.tier}`, tier: m.tier, cost: 0, priority: 10, brain: new GoogleBrain(p, pick) }];
    }
    return [candidatesForOne(m, env)];
  });
}

function candidatesForOne(m: Exclude<ModelsFile["models"][number], { provider: "google" }>, env: Env): Candidate {
  if (m.provider === "anthropic") {
    return { id: m.id ?? `anthropic/${m.model}`, tier: m.tier, cost: m.cost ?? 1, brain: new AnthropicBrain({ model: m.model }) };
  }
  const apiKey = m.apiKeyEnv ? env[m.apiKeyEnv] : undefined;
  return {
    id: m.id ?? `${new URL(m.baseUrl).host}/${m.model}`,
    tier: m.tier,
    cost: m.cost ?? (m.price ? m.price[0] + m.price[1] : 0),
    brain: new OpenAICompatBrain({ baseUrl: m.baseUrl, model: m.model, apiKey, vision: m.vision, price: m.price, headers: m.headers }),
  };
}

/** A tier from the environment: "Strong" works, an unknown word is "balanced" (never a tier the router cannot rank). */
function tierOf(v: string | undefined): "fast" | "balanced" | "strong" {
  const t = v?.trim().toLowerCase();
  return t === "fast" || t === "strong" ? t : "balanced";
}

/** The model list implied by the environment: OmniRoute first, then any configured open-model backups. */
export function modelsFromEnv(env: Env = process.env): ModelsFile {
  const models: ModelsFile["models"] = [];
  {
    // An empty value (a .env template line) means unset, not "" — fetch("/chat/completions") goes nowhere.
    const baseUrl = env.OMNIROUTE_URL?.trim() || "http://localhost:20128/v1";
    const key = env.OMNIROUTE_API_KEY ? "OMNIROUTE_API_KEY" : undefined;
    const add = (tier: "fast" | "balanced" | "strong", model: string) =>
      models.push({ provider: "openai", id: `omniroute/${model}#${tier}`, baseUrl, model, tier, apiKeyEnv: key, vision: env.OMNIROUTE_VISION === "on" });
    add("balanced", env.OMNIROUTE_MODEL?.trim() || "auto");
    if (env.OMNIROUTE_FAST_MODEL) add("fast", env.OMNIROUTE_FAST_MODEL);
    if (env.OMNIROUTE_STRONG_MODEL) add("strong", env.OMNIROUTE_STRONG_MODEL);
  }
  if (env.ARCHITECT_OPENAI_BASE_URL && env.ARCHITECT_OPENAI_MODEL) {
    models.push({
      provider: "openai",
      baseUrl: env.ARCHITECT_OPENAI_BASE_URL,
      model: env.ARCHITECT_OPENAI_MODEL,
      tier: tierOf(env.ARCHITECT_OPENAI_TIER),
      apiKeyEnv: env.ARCHITECT_OPENAI_API_KEY ? "ARCHITECT_OPENAI_API_KEY" : undefined,
      vision: env.ARCHITECT_OPENAI_VISION === "on",
    });
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_TOKEN) {
    const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`;
    models.push(
      { provider: "openai", id: "workers-ai/gpt-oss-120b", baseUrl, model: "@cf/openai/gpt-oss-120b", tier: "strong", apiKeyEnv: "CLOUDFLARE_AI_TOKEN" },
      { provider: "openai", id: "workers-ai/gpt-oss-20b", baseUrl, model: "@cf/openai/gpt-oss-20b", tier: "fast", apiKeyEnv: "CLOUDFLARE_AI_TOKEN" },
    );
  }
  if (env.GROQ_API_KEY) {
    const baseUrl = "https://api.groq.com/openai/v1";
    models.push(
      { provider: "openai", id: "groq/gpt-oss-120b", baseUrl, model: "openai/gpt-oss-120b", tier: "strong", apiKeyEnv: "GROQ_API_KEY" },
      { provider: "openai", id: "groq/qwen3-32b", baseUrl, model: "qwen/qwen3-32b", tier: "balanced", apiKeyEnv: "GROQ_API_KEY" },
      { provider: "openai", id: "groq/gpt-oss-20b", baseUrl, model: "openai/gpt-oss-20b", tier: "fast", apiKeyEnv: "GROQ_API_KEY" },
    );
  }
  // Built in: the free open-weight model on rchtch.app, so a fresh install works with no key.
  // It is the fallback when OmniRoute is not running and nothing else is configured.
  if (env.ARCHITECT_FREE !== "off" && models.length === 1 && !env.OMNIROUTE_URL) {
    models.push({
      provider: "openai",
      id: "free/glm-4.7-flash",
      baseUrl: env.ARCHITECT_FREE_URL ?? FREE_BASE_URL,
      model: env.ARCHITECT_FREE_MODEL ?? "@cf/zai-org/glm-4.7-flash",
      tier: "balanced",
      cost: 0.5,
    });
  }
  // Google free tier goes first when a key exists; everything above stays as the fallback chain.
  if (googleKey(env) && env.ARCHITECT_GOOGLE !== "off") {
    models.unshift(
      { provider: "google", id: "google/best#strong", tier: "strong", pick: "best" },
      { provider: "google", id: "google/auto#balanced", tier: "balanced", pick: "auto" },
      { provider: "google", id: "google/auto#fast", tier: "fast", pick: "auto" },
    );
  }
  return { models };
}

/**
 * True when the operator named a model source.
 * The OmniRoute default that `modelsFromEnv` always includes does not count, so the
 * hosted Worker can still use its Workers AI binding when nothing is set.
 */
export function hasExplicitModelConfig(env: Env = process.env): boolean {
  return Boolean(
    env.ANTHROPIC_API_KEY ||
      env.ARCHITECT_BRAIN === "anthropic" ||
      env.OMNIROUTE_URL ||
      (env.ARCHITECT_OPENAI_BASE_URL && env.ARCHITECT_OPENAI_MODEL) ||
      (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_TOKEN) ||
      env.GROQ_API_KEY ||
      googleKey(env) ||
      env.AI_PROVIDERS_JSON ||
      env.AI_PROVIDERS_FILE ||
      env.ARCHITECT_MODELS_FILE,
  );
}

export function loadModelsFile(file: string): ModelsFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`could not read ${file}: ${err instanceof Error ? err.message : err}`);
  }
  const parsed = ModelsFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${file} is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}

/** The brain Architect uses by default. */
export function brainFromEnv(env: Env = process.env, cwd = process.cwd(), dataDir?: string): Brain {
  if (env.ARCHITECT_BRAIN === "anthropic") return new AnthropicBrain();
  const file = env.ARCHITECT_MODELS_FILE ?? path.join(cwd, "architect.models.json");
  const config = existsSync(file) ? loadModelsFile(file) : modelsFromEnv(env);
  const explicit = [...candidatesFrom(config, env), ...customCandidates(env)];
  return new RouterBrain([...explicit, ...autoDetectCandidates(dataDir ?? cwd, env)], { ...DEFAULT_POLICY, ...config.policy });
}

/**
 * Providers AutoDetect found and the operator adopted (`architect models detect --apply`).
 * They sit behind every explicitly configured source and are skipped entirely when
 * ARCHITECT_AUTODETECT=off, so detection can only ever widen the fallback chain.
 */
export function autoDetectCandidates(dataDir: string, env: Env = process.env): Candidate[] {
  if (env.ARCHITECT_AUTODETECT === "off") return [];
  const cache = readDetectedCacheSync(dataDir);
  if (!cache || cache.stale) return [];
  return cache.entries.flatMap((e) => {
    try {
      return candidatesForProvider(e, env);
    } catch {
      return [];
    }
  });
}
