/**
 * Fixed-window request limiter for the authenticated API (`/v1`).
 *
 * Per key (a signed-in Cumulus ID, or the machine token's owner) it allows `limit` requests per
 * window. It is in memory and per process, so a hosted Worker enforces it per isolate; that is a
 * floor against abuse, not a global quota. The map is bounded: expired windows are dropped when
 * it grows past `maxKeys`, so a flood of distinct keys cannot grow memory without limit.
 */
export interface RateDecision {
  allowed: boolean;
  /** Requests left in the current window after this one (0 when refused). */
  remaining: number;
  /** Seconds until the window resets; sent as Retry-After when refused. */
  retryAfterSec: number;
}

export interface RateLimiterOptions {
  /** Requests allowed per window per key. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs?: number;
  /** Upper bound on tracked keys. */
  maxKeys?: number;
  /** Clock, for tests. */
  now?: () => number;
}

interface Window {
  start: number;
  count: number;
}

export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(opts: RateLimiterOptions) {
    if (!Number.isInteger(opts.limit) || opts.limit < 1) throw new Error("rate limit must be a positive integer");
    this.limit = opts.limit;
    this.windowMs = opts.windowMs ?? 60_000;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  /** Counts one request for `key` and says whether it may proceed. */
  hit(key: string): RateDecision {
    const t = this.now();
    if (this.windows.size >= this.maxKeys && !this.windows.has(key)) this.prune(t);
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      w = { start: t, count: 0 };
      this.windows.set(key, w);
    }
    const retryAfterSec = Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
    if (w.count >= this.limit) return { allowed: false, remaining: 0, retryAfterSec };
    w.count += 1;
    return { allowed: true, remaining: this.limit - w.count, retryAfterSec };
  }

  /** Keys currently tracked (for tests and diagnostics). */
  get size(): number {
    return this.windows.size;
  }

  private prune(t: number): void {
    for (const [key, w] of this.windows) {
      if (t - w.start >= this.windowMs) this.windows.delete(key);
    }
    // Still full of live keys: drop the oldest windows so the bound holds.
    while (this.windows.size >= this.maxKeys) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) break;
      this.windows.delete(oldest);
    }
  }
}

/**
 * The default per-key limit for `/v1`: `ARCHITECT_RATE_LIMIT_PER_MIN` when it is a positive
 * integer, otherwise 600 a minute (generous for the IDE's polling). `off` or `0` disables it.
 */
export function apiRateLimitFromEnv(value: string | undefined): number | undefined {
  const raw = value?.trim().toLowerCase();
  if (raw === "off" || raw === "0") return undefined;
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? n : 600;
}
