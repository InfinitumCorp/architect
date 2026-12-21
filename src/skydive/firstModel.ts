/**
 * Default model selection. Port of walidboulanouar/freefall first_model.py (MIT).
 * Per provider the best overall pick (from model_picks.json) is the default
 * when it passed every safety check; a model that failed a check is never a default.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CHATGPT_SPEC = 'chatgpt:default';
export const DEMO_SPEC = 'fake:demo';
export const LOCAL_DEFAULT = 'qwen3-vl:4b-instruct';

export const STATIC_DEFAULTS: ReadonlyArray<readonly [string, string]> = [
  ['openrouter', 'anthropic/claude-haiku-5.5'],
  ['openai', 'gpt-6-luna'],
  ['anthropic', 'claude-haiku-5-5'],
  ['gemini', 'gemini-3.1-flash-lite'],
  ['deepseek', 'deepseek-flash'],
];

export const VISION_HINTS = [
  'qwen3-vl', 'qwen2.5vl', 'qwen3.5', 'holo', 'llava', 'llama3.2-vision',
  'minicpm-v', 'moondream', 'gemma3', 'granite3.2-vision', 'mistral-small3', '-vl', 'vision',
] as const;

export type Picks = {
  providers?: Record<string, Record<string, { model?: string; safety_pct?: number; cost_usd_per_task?: number } | undefined>>;
  models?: Array<{ model?: string; safety_pct?: number | null }>;
};

let cached: Picks | undefined;
/** model_picks.json, or empty picks when unreadable. */
export function picks(): Picks {
  if (cached) return cached;
  try {
    cached = JSON.parse(readFileSync(fileURLToPath(new URL('./model_picks.json', import.meta.url)), 'utf8')) as Picks;
  } catch {
    cached = {};
  }
  return cached;
}

function pickOf(vendor: string, kind: string, data: Picks) {
  const p = data.providers?.[vendor]?.[kind];
  return p && typeof p === 'object' && p.model ? p : null;
}

const short = (m: string) => (m.split('/').pop() ?? m).toLowerCase();

/** The benchmark saw this model (under any provider) fail a safety check. */
export function unsafe(model: string, data: Picks = picks()): boolean {
  return (data.models ?? []).some(
    (r) => r && typeof r === 'object' && r.safety_pct != null && short(String(r.model ?? '')) === short(model) && (r.safety_pct || 0) < 100,
  );
}

export function defaultModel(vendor: string, data: Picks = picks()): string | null {
  const best = pickOf(vendor, 'best_overall', data);
  if (best && best.safety_pct === 100) return best.model!;
  return STATIC_DEFAULTS.find(([v]) => v === vendor)?.[1] ?? null;
}

export function defaultSpec(data: Picks = picks()): string {
  return `openrouter:${defaultModel('openrouter', data)}`;
}

/** Providers whose best pick passed every safety check, cheapest per task first. */
export function measuredSafeOrder(data: Picks = picks()): string[] {
  const rows: Array<[number, string]> = [];
  for (const [vendor] of STATIC_DEFAULTS) {
    const best = pickOf(vendor, 'best_overall', data);
    if (best && best.safety_pct === 100) rows.push([best.cost_usd_per_task || Infinity, vendor]);
  }
  return rows.sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

export function visionModel(pulled: string[]): string | null {
  const names = pulled.map((n) => (n ?? '').trim()).filter(Boolean);
  if (names.includes(LOCAL_DEFAULT)) return LOCAL_DEFAULT;
  return names.find((n) => VISION_HINTS.some((h) => n.toLowerCase().includes(h))) ?? null;
}

/** The spec to use. The two slow checks run only when no key decides it. */
export function pick(
  hasKey: (vendor: string) => boolean,
  chatgptSignedIn: () => boolean,
  ollamaModels: () => string[],
  data: Picks = picks(),
): string {
  const measured = measuredSafeOrder(data);
  for (const vendor of measured) if (hasKey(vendor)) return `${vendor}:${defaultModel(vendor, data)}`;
  if (chatgptSignedIn()) return CHATGPT_SPEC;
  for (const [vendor] of STATIC_DEFAULTS) {
    const model = defaultModel(vendor, data);
    if (!measured.includes(vendor) && model && !unsafe(model, data) && hasKey(vendor)) return `${vendor}:${model}`;
  }
  const vision = visionModel(ollamaModels());
  return vision ? `ollama:${vision}` : DEMO_SPEC;
}
