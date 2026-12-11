/**
 * LLM harness auto-detect ("Sense"): scan this machine and environment for every place an
 * LLM might already be running or keyed, probe each one with a harmless one-token request,
 * and hand what answers back to the router as ordinary provider candidates.
 *
 * Nobody should have to teach Architect which models they have. A laptop running Ollama,
 * a desktop with LM Studio, a GPU box serving vLLM and a pocket full of cloud keys are all
 * "the same brain in different rooms": Architect walks the rooms, knocks once, and remembers
 * who answered.
 *
 *   architect models detect           # scan, probe and print; nothing is written
 *   architect models detect --apply   # adopt what answered (cache + merge architect.models.json)
 *   GET  /v1/detect                   # the same scan over the API
 *
 * Design rules:
 * - Loopback only for the machine sweep; external hosts are probed only when their key is set.
 * - Probes send exactly one completion request with max_tokens 1. Response text is never read
 *   or logged — only status codes, latency and model listings.
 * - Secrets never enter the report: entries carry env-var NAMES, never key values.
 * - Open-weight/self-hosted providers are adopted automatically. Anthropic stays opt-in by
 *   design (ARCHITECT_BRAIN=anthropic) and Google/Cloudflare already have first-class config;
 *   detection reports them as "already configured" instead of duplicating candidates.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { ProviderEntry } from "./providers-schema.js";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** Where self-hosted harnesses answer, in knock order. */
export const LOCAL_PORTS = [11434, 1234, 8080, 8000] as const;
const LOOPBACK_HOSTS = ["127.0.0.1", "[::1]"] as const;
const LIST_TIMEOUT_MS = 1_500;
const PROBE_TIMEOUT_MS = 4_000;
/** Never adopt more than this many discovered ids per provider into smart/fast lists. */
const MAX_MODELS = 12;

/** Model-id shapes that cannot hold a conversation; the same families other routers skip. */
const NOT_CHAT = /embed|tts|image|imagen|audio|whisper|transcribe|moderation|rerank|dall-e|vision-only|speech|video|realtime|live|guard|clip/i;
const SMALL = /mini|small|flash|lite|haiku|instant|nano|\b[1-9]b\b|\b[1-3]\db\b/i;

/** Cloud providers keyed through the environment. baseUrl is the OpenAI-compatible root. */
export const ENV_PROVIDERS: Array<{ env: string; name: string; baseUrl: string }> = [
  { env: "OPENROUTER_API_KEY", name: "openrouter", baseUrl: "https://openrouter.ai/api/v1" },
  { env: "GROQ_API_KEY", name: "groq", baseUrl: "https://api.groq.com/openai/v1" },
  { env: "TOGETHER_API_KEY", name: "together", baseUrl: "https://api.together.xyz/v1" },
  { env: "MISTRAL_API_KEY", name: "mistral", baseUrl: "https://api.mistral.ai/v1" },
  { env: "DEEPSEEK_API_KEY", name: "deepseek", baseUrl: "https://api.deepseek.com/v1" },
  { env: "XAI_API_KEY", name: "xai", baseUrl: "https://api.x.ai/v1" },
  { env: "FIREWORKS_API_KEY", name: "fireworks", baseUrl: "https://api.fireworks.ai/inference/v1" },
];

export interface DetectedProvider {
  /** Router-safe unique name, e.g. "ollama", "lmstudio-1234", "groq". */
  name: string;
  kind: "openai" | "anthropic";
  baseUrl: string;
  apiKeyEnv?: string;
  /** env var names that would add this provider even if not detected live */
  /** How we found it. */
  source: "loopback" | "env";
  reachable: boolean;
  listed: boolean;
  responded: boolean;
  latencyMs?: number;
  models: string[];
  /** Who manages it outside AutoDetect — reported, never re-adopted as a duplicate. */
  note?: string;
}

export interface DetectReport {
  at: string;
  scannedPorts: number[];
  found: DetectedProvider[];
  warnings: string[];
}

function chatUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, "")}/chat/completions`;
}
function modelsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, "")}/models`;
}

async function listModels(f: Fetch, url: string, headers: Record<string, string>): Promise<{ ok: boolean; ids: string[] }> {
  try {
    const res = await f(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, ids: [] };
    const body = (await res.json().catch(() => undefined)) as { data?: Array<{ id?: string }>; models?: Array<{ name?: string }> } | undefined;
    const ids =
      body?.data?.map((m) => String(m.id ?? "")).filter(Boolean) ??
      body?.models?.map((m) => String(m.name ?? "")).filter(Boolean) ??
      [];
    return { ok: true, ids };
  } catch {
    return { ok: false, ids: [] };
  }
}

/**
 * One harmless completion per endpoint. Any HTTP answer counts as "responding"; only network
 * death means the server is down. The response body is never parsed for content.
 */
async function probe(f: Fetch, url: string, model: string, headers: Record<string, string>): Promise<{ responded: boolean; latencyMs?: number }> {
  const t0 = Date.now();
  try {
    const res = await f(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    void res.body?.cancel().catch(() => {});
    return { responded: true, latencyMs: Date.now() - t0 };
  } catch {
    return { responded: false };
  }
}

function splitSpeed(ids: string[]): { smart: string[]; fast: string[] } {
  const clean = [...new Set(ids.filter((id) => !NOT_CHAT.test(id)))].slice(0, MAX_MODELS);
  if (!clean.length) return { smart: [], fast: [] };
  const fastIds = clean.filter((id) => SMALL.test(id));
  const big = clean.filter((id) => !SMALL.test(id));
  return { smart: big.length ? big : fastIds.slice(0, 1), fast: fastIds.length ? fastIds : big.slice(0, 1) };
}

const H = (key?: string): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});

/** Scan loopback ports for a self-hosted OpenAI-compatible harness (Ollama, LM Studio, vLLM…). */
export async function detectLocal(f: Fetch = fetch, hosts: readonly string[] = LOOPBACK_HOSTS, ports: readonly number[] = LOCAL_PORTS): Promise<DetectedProvider[]> {
  const attempts: Array<{ host: string; port: number }> = [];
  for (const host of hosts) for (const port of ports) attempts.push({ host, port });

  const results = await Promise.all(
    attempts.map(async ({ host, port }): Promise<DetectedProvider | undefined> => {
      const base = `http://${host}:${port}/v1`;
      const listing = await listModels(f, modelsUrl(base), {});
      let ids = listing.ok ? listing.ids : [];
      // Ollama answers /v1/models on newer builds; older builds expose /api/tags only.
      if (!ids.length && port === 11434) {
        try {
          const tags = await f(`http://${host}:${port}/api/tags`, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
          if (tags.ok) {
            const body = (await tags.json().catch(() => undefined)) as { models?: Array<{ name?: string }> } | undefined;
            ids = body?.models?.map((m) => String(m.name ?? "")).filter(Boolean) ?? [];
          }
        } catch {
          /* nothing answering here */
        }
      }
      if (!ids.length) return undefined;
      const probeResult = await probe(f, chatUrl(base), ids[0]!, {});
      const label = host === "127.0.0.1" ? `${port}` : `${port}-v6`;
      return {
        name: portName(port, label),
        kind: "openai",
        baseUrl: base,
        source: "loopback",
        reachable: true,
        listed: true,
        responded: probeResult.responded,
        latencyMs: probeResult.latencyMs,
        models: [...new Set(ids.filter((id) => !NOT_CHAT.test(id)))].slice(0, MAX_MODELS),
      } satisfies DetectedProvider;
    }),
  );
  return results.filter((r): r is DetectedProvider => !!r);
}

/** Stable, collision-free name per port so two servers never merge in the cache. */
function portName(port: number, label: string): string {
  const known: Record<number, string> = { 11434: "ollama", 1234: "lmstudio", 8080: "llamacpp", 8000: "vllm" };
  const base = known[port];
  if (!base) return `local-${label}`;
  return base === "ollama" || port === 1234 ? base : `${base}-${label}`;
}

/** Cloud providers whose keys are sitting in the environment right now. */
export async function detectFromEnv(env: Env, f: Fetch = fetch): Promise<DetectedProvider[]> {
  const out: DetectedProvider[] = [];
  for (const p of ENV_PROVIDERS) {
    const key = env[p.env]?.trim();
    if (!key) continue;
    const listing = await listModels(f, modelsUrl(p.baseUrl), H(key));
    const speeds = splitSpeed(listing.ids);
    const first = speeds.smart[0] ?? listing.ids[0];
    const ping = first ? await probe(f, chatUrl(p.baseUrl), first, H(key)) : { responded: false };
    out.push({
      name: p.name,
      kind: "openai",
      baseUrl: p.baseUrl,
      apiKeyEnv: p.env,
      source: "env",
      reachable: true,
      listed: listing.ok && listing.ids.length > 0,
      responded: ping.responded,
      latencyMs: ping.latencyMs,
      models: [...speeds.smart, ...speeds.fast].filter(Boolean).slice(0, MAX_MODELS),
    });
  }
  if (env.ANTHROPIC_API_KEY?.trim()) {
    out.push({ name: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com/v1", source: "env", reachable: true, listed: false, responded: false, models: [], note: "first-class: opt in with ARCHITECT_BRAIN=anthropic" });
  }
  if ((env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY)?.trim()) {
    out.push({ name: "google", kind: "openai", baseUrl: "", source: "env", reachable: true, listed: false, responded: false, models: [], note: "already configured first-class via GEMINI_API_KEY" });
  }
  if (env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_AI_TOKEN?.trim()) {
    out.push({ name: "cloudflare-workers-ai", kind: "openai", baseUrl: "", source: "env", reachable: true, listed: false, responded: false, models: [], note: "already configured first-class via CLOUDFLARE_*" });
  }
  return out;
}

/** Full scan: machine sweep + environment keys, deduplicated and never duplicating first-class config. */
export async function detectProviders(env: Env = process.env, f: Fetch = fetch): Promise<DetectReport> {
  const [local, cloud] = await Promise.all([detectLocal(f), detectFromEnv(env, f)]);
  const seenBase = new Set<string>();
  const seenName = new Set<string>();
  const found: DetectedProvider[] = [];
  for (const d of [...local, ...cloud]) {
    if (d.note) continue; // informational entries do not collide
    const key = d.kind === "openai" && d.baseUrl ? new URL(d.baseUrl).host : d.name;
    if (seenBase.has(key) || seenName.has(d.name)) continue;
    seenBase.add(key);
    seenName.add(d.name);
    found.push(d);
  }
  const warnings: string[] = [];
  if (env.ARCHITECT_AUTODETECT === "off") warnings.push("ARCHITECT_AUTODETECT=off: detected providers will not join the router until you turn it back on");
  return {
    at: new Date().toISOString(),
    scannedPorts: [...LOCAL_PORTS],
    found: [...found, ...local.concat(cloud).filter((d) => d.note)],
    warnings,
  };
}

/** Turn a report into AI_PROVIDER-style entries the router already understands. */
export function reportToProviderEntries(report: DetectReport): ProviderEntry[] {
  return report.found
    .filter((d) => !d.note && d.baseUrl)
    .map((d) => {
      const { smart, fast } = splitSpeed(d.models);
      return {
        name: `auto/${d.name}`,
        kind: d.kind,
        baseUrl: d.baseUrl,
        ...(d.apiKeyEnv ? { apiKeyEnv: d.apiKeyEnv } : {}),
        ...(smart.length ? { smart: smart.slice(0, 6), fast: (fast.length ? fast : smart).slice(0, 6) } : {}),
        priority: 40,
        cost: 0,
      };
    })
    .filter((e) => e.smart || !e.apiKeyEnv);
}

// ───────────────────────── cache ─────────────────────────

export interface DetectedCache {
  savedAt: string;
  entries: ProviderEntry[];
}
const CACHE_AGE_MS = 7 * 24 * 3_600_000;

/** Adopted detections live here so brainFromEnv can pick them up synchronously, zero startup cost. */
export function cachePath(dataDir: string): string {
  return `${dataDir.replace(/[\\/]+$/, "")}/detected-models.json`;
}

export function writeDetectedCacheSync(dataDir: string, entries: ProviderEntry[]): DetectedCache {
  mkdirSync(dataDir, { recursive: true });
  const cache: DetectedCache = { savedAt: new Date().toISOString(), entries };
  writeFileSync(cachePath(dataDir), JSON.stringify(cache, null, 2));
  return cache;
}

/** Fresh-enough cache entries, or nothing. Stale caches are reported, not used. */
export function readDetectedCacheSync(dataDir: string): { entries: ProviderEntry[]; stale: boolean } | undefined {
  const file = cachePath(dataDir);
  if (!existsSync(file)) return undefined;
  try {
    const cache = JSON.parse(readFileSync(file, "utf8")) as DetectedCache;
    if (!Array.isArray(cache.entries)) return undefined;
    const age = Date.now() - new Date(cache.savedAt).getTime();
    return { entries: cache.entries, stale: age > CACHE_AGE_MS };
  } catch {
    return undefined;
  }
}
