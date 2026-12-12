import type { Score } from "./types.js";

/** Token usage for one model call. */
export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Exact cost when the brain knows it (open models, gateways). Overrides the price table. */
  costUsd?: number;
}

export interface RunUsage extends Omit<TurnUsage, "costUsd"> {
  calls: number;
  costUsd: number;
}

/** USD per million tokens: input, output, cache read, cache write (5-minute). */
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-fable-5-1": [10, 50, 0.25, 12.5],
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.2, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};

/**
 * Prices a model id. Exact ids first; then the known id inside a decorated one ("anthropic/…",
 * a dated snapshot, a "[1m]" suffix, "us.anthropic.…-v1:0") so a cheaper model is not billed — and
 * a budget not exhausted — at the default rate. Unknown models are priced at the default.
 */
export function priceFor(model: string): [number, number, number, number] {
  const exact = PRICES[model];
  if (exact) return exact;
  const id = String(model ?? "").toLowerCase();
  const known = Object.keys(PRICES)
    .filter((k) => new RegExp(`(?:^|[^a-z0-9])${k.replace(/-/g, "\\-")}(?![0-9])`).test(id))
    .sort((a, b) => b.length - a.length)[0];
  return PRICES[known ?? "claude-opus-5-5"]!;
}

export function emptyUsage(): RunUsage {
  return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
}

export function costOf(u: TurnUsage, model: string): number {
  const [i, o, r, w] = priceFor(model);
  return (u.inputTokens * i + u.outputTokens * o + u.cacheReadTokens * r + u.cacheWriteTokens * w) / 1_000_000;
}

/** Usage of several attempts at one call, so retries are billed too. */
export function sumUsage(a: TurnUsage | undefined, b: TurnUsage): TurnUsage {
  if (!a) return b;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    ...(a.costUsd === undefined && b.costUsd === undefined ? {} : { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) }),
  };
}

/** The same usage with its cost fixed in, so it can be summed with another model's usage. */
export function pricedUsage(u: TurnUsage, model: string): TurnUsage {
  return { ...u, costUsd: u.costUsd ?? costOf(u, model) };
}

/** Usage a failed call had already spent (failed attempts are billed too), if the error carries it. */
export function spentBy(err: unknown): TurnUsage | undefined {
  const u = err && typeof err === "object" ? (err as { usage?: unknown }).usage : undefined;
  return u && typeof u === "object" && typeof (u as TurnUsage).inputTokens === "number" ? (u as TurnUsage) : undefined;
}

/** Record on an error the usage spent before it was thrown; returns the error for rethrowing. */
export function chargeError<E>(err: E, u: TurnUsage | undefined): E {
  if (!u || !err || typeof err !== "object") return err;
  try {
    (err as { usage?: TurnUsage }).usage = sumUsage(spentBy(err), u);
  } catch {
    /* a frozen error: nothing to record on */
  }
  return err;
}

export function addUsage(total: RunUsage, u: TurnUsage, model: string): RunUsage {
  total.calls += 1;
  total.inputTokens += u.inputTokens;
  total.outputTokens += u.outputTokens;
  total.cacheReadTokens += u.cacheReadTokens;
  total.cacheWriteTokens += u.cacheWriteTokens;
  total.costUsd = Math.round((total.costUsd + (u.costUsd ?? costOf(u, model))) * 1e6) / 1e6;
  return total;
}

/**
 * A rough pre-run estimate. Assumes 6–20 model turns per step plus verification, with most
 * input served from the prompt cache. Shown before long runs so nobody is surprised by the bill.
 */
export function estimateCost(score: Score, model: string): { lowUsd: number; highUsd: number } {
  const steps = score.steps.length + 1; // + verification
  const perTurn = (cachedIn: number, freshIn: number, out: number) =>
    costOf({ inputTokens: freshIn, outputTokens: out, cacheReadTokens: cachedIn, cacheWriteTokens: freshIn / 2 }, model);
  const low = steps * 6 * perTurn(8_000, 2_000, 600);
  const high = steps * 20 * perTurn(30_000, 6_000, 2_000);
  return { lowUsd: Math.round(low * 100) / 100, highUsd: Math.round(high * 100) / 100 };
}
