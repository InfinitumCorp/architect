/**
 * Provider contract and shared value types.
 * Ported from walidboulanouar/freefall src/freefall/types.py and
 * providers/base.py (MIT). A provider streams plain text; the brain parses
 * complete command lines out of it while the model is still writing.
 */
import { Delta } from '../streamGuard.js';
import { redact } from '../redact.js';

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** One captured, downscaled, JPEG-encoded screen frame. */
export interface Frame {
  jpeg: Uint8Array;
  width: number;
  height: number;
  t: number;
  seq?: number;
  label?: string;
}
export const frameMime = (_f: Frame): string => 'image/jpeg';
export const frameB64 = (f: Frame): string => Buffer.from(f.jpeg).toString('base64');
export const frameDataUrl = (f: Frame): string => `data:image/jpeg;base64,${frameB64(f)}`;

export interface ToolSpec {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

/** Monotonic millisecond marks for one streamed request. */
export class StreamTiming {
  requestStart = performance.now();
  headersAt: number | null = null;
  firstTokenAt: number | null = null;
  doneAt: number | null = null;
  inputTokens: number | null = null;
  outputTokens: number | null = null;
  /** The reply stopped at the output token limit: its last line may be cut. */
  truncated = false;
  markHeaders(): void { if (this.headersAt === null) this.headersAt = performance.now(); }
  markToken(): void { if (this.firstTokenAt === null) this.firstTokenAt = performance.now(); }
  markDone(): void { this.doneAt = performance.now(); }
}

export interface StreamOptions {
  images?: readonly Frame[];
  tools?: readonly ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface Provider {
  name: string;
  supportsImages: boolean;
  supportsAudioIn: boolean;
  timing: StreamTiming;
  stream(messages: Message[], opts?: StreamOptions): AsyncIterable<string | Delta>;
}

/** HTTP or protocol failure. The message is scrubbed of keys and token shapes. */
export class ProviderError extends Error {
  status: number | null;
  retryAfter: number | null;
  constructor(message: string, opts: { status?: number | null; retryAfter?: number | null } = {}) {
    super(redact(message));
    this.name = 'ProviderError';
    this.status = opts.status ?? null;
    this.retryAfter = opts.retryAfter ?? null;
  }
}

export const BLIP_STATUS: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
export const BLIP_WAIT_S = 1.0;
export const BLIP_MAX_WAIT_S = 5.0;

/** Retry-After in seconds (the delta form; an HTTP date is ignored). */
export function parseRetryAfter(value: string | null | undefined): number | null {
  const t = (value ?? '').trim();
  if (!/^[+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const s = Number(t);
  return Number.isFinite(s) && s >= 0 ? s : null;
}

function* chain(exc: unknown): Generator<unknown> {
  const seen = new Set<unknown>();
  let e: unknown = exc;
  while (e !== undefined && e !== null && !seen.has(e)) {
    seen.add(e);
    yield e;
    e = (e as { cause?: unknown }).cause;
  }
}

function statusOf(e: unknown): number | null {
  if (!(e instanceof ProviderError)) return null;
  if (e.status !== null) return e.status;
  const m = /\bHTTP (\d{3})\b/.exec(e.message);
  return m ? Number(m[1]) : null;
}

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
function isNetwork(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === 'TimeoutError') return true;
  if (e instanceof TypeError && /fetch failed|terminated/i.test(e.message)) return true;
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' && NETWORK_CODES.has(code);
}

/** Seconds to wait before planning the turn once more, or null when not a blip. */
export function blipDelay(exc: unknown): number | null {
  for (const e of chain(exc)) {
    const st = statusOf(e);
    if (st !== null && BLIP_STATUS.has(st)) {
      const wait = e instanceof ProviderError ? e.retryAfter : null;
      return wait !== null ? Math.min(BLIP_MAX_WAIT_S, wait) : BLIP_WAIT_S;
    }
    if (isNetwork(e)) return BLIP_WAIT_S;
  }
  return null;
}

/** What the user can do about a failed model call, in one sentence. */
export function nextStep(exc: unknown): string | null {
  for (const e of chain(exc)) {
    const st = statusOf(e);
    if (st === 401 || st === 403) return 'Re-enter the key in Settings > Models (or check the key variable for the command line).';
    if (st === 429) return 'Wait a minute or pick another model.';
    if (st !== null && BLIP_STATUS.has(st)) return 'Try again in a minute or pick another model.';
    if (isNetwork(e)) return 'Check your connection or proxy, then try again.';
  }
  return null;
}

/** The server could not parse the model's own reply (Ollama Qwen tool-call parser). */
export function unreadableReply(exc: unknown): boolean {
  if (!(exc instanceof ProviderError)) return false;
  const t = exc.message.toLowerCase();
  return t.includes('xml syntax error') || t.includes('tool call parsing failed');
}
