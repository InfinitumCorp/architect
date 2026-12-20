/**
 * Shared HTTP helpers for adapters (global fetch only, no vendor SDKs).
 * Ported from walidboulanouar/freefall src/freefall/providers/_http.py (MIT).
 */
import { redactProviderText } from '../redact.js';
import { isLoopback } from './config.js';
import { ProviderError, StreamTiming, parseRetryAfter } from './types.js';

export const DEFAULT_TIMEOUT_MS = 60_000;
/** A model server on this computer may need minutes before its first token. */
export const LOCAL_TIMEOUT_MS = 300_000;

export function timeoutFor(url: string): number {
  try { return isLoopback(new URL(url).hostname) ? LOCAL_TIMEOUT_MS : DEFAULT_TIMEOUT_MS; } catch { return DEFAULT_TIMEOUT_MS; }
}

export const USER_AGENT = 'freefall/0.1';

/** Error message only, credentials scrubbed, keeping the error code when present. */
export function safeErrorText(body: string, limit = 400): string {
  let text = body;
  try {
    const data = JSON.parse(body);
    let err: unknown = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>).error ?? data : data;
    if (Array.isArray(err) && err.length && err[0] && typeof err[0] === 'object') {
      const first = err[0] as Record<string, unknown>;
      err = first.error ?? first;
    }
    if (err && typeof err === 'object') {
      const o = err as Record<string, unknown>;
      text = String(o.message ?? o.type ?? o.status ?? JSON.stringify(o));
      const code = o.code ?? o.status;
      if ((typeof code === 'string' || typeof code === 'number') && !text.includes(String(code))) text = `${text} (${code})`;
    } else {
      text = String(err);
    }
  } catch { /* not JSON: keep the raw text */ }
  return redactProviderText(text).slice(0, limit);
}

export function modelNotFoundHint(modelSpec: string): string {
  const vendor = modelSpec.split(':')[0];
  return ` Freefall asked this server for the model "${modelSpec}", from the \`provider\` setting. Pick a model the server has: provider = "${vendor}:<model name>".`;
}

/** Split an SSE byte stream into `data:` payloads; null marks an event boundary. */
export async function* sseData(body: ReadableStream<Uint8Array>, host: string, contentType: string): AsyncGenerator<string | null> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let sawData = false;
  let done = false;
  const lines: string[] = [];
  try {
    while (!done) {
      const { value, done: d } = await reader.read();
      if (d) { done = true; buf += dec.decode(); } else buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.search(/\r\n|\n|\r/)) >= 0) {
        const m = /^(\r\n|\n|\r)/.exec(buf.slice(i))![0];
        lines.push(buf.slice(0, i));
        buf = buf.slice(i + m.length);
      }
      if (done && buf) { lines.push(buf); buf = ''; }
      while (lines.length) {
        const line = lines.shift()!;
        if (!line) { yield null; continue; }
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (!data) continue;
          sawData = true;
          if (data === '[DONE]') return;
          yield data;
        }
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
  if (!sawData) throw new ProviderError(`${host} sent no stream events (reply type ${contentType.split(';')[0] || 'no content type'})`);
  yield null;
}

export interface SseRequest {
  url: string;
  headers: Record<string, string>;
  payload: unknown;
  timing?: StreamTiming;
  modelSpec?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function withTimeout(url: string, signal?: AbortSignal): { signal: AbortSignal; clear: () => void } {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(Object.assign(new Error('request timed out'), { name: 'TimeoutError' })), timeoutFor(url));
  const onAbort = () => ctl.abort(signal!.reason);
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  return { signal: ctl.signal, clear: () => { clearTimeout(t); signal?.removeEventListener('abort', onAbort); } };
}

async function httpError(resp: Response, url: string, modelSpec?: string): Promise<ProviderError> {
  const host = new URL(url).host.split(':')[0];
  let text = `HTTP ${resp.status} from ${host}: ${safeErrorText(await resp.text())}`;
  if (resp.status === 404 && modelSpec) text += modelNotFoundHint(modelSpec);
  return new ProviderError(text, { status: resp.status, retryAfter: parseRetryAfter(resp.headers.get('retry-after')) });
}

/** POST `payload` and yield each SSE `data:` JSON object as it arrives. */
export async function* sseJson(req: SseRequest): AsyncGenerator<Record<string, unknown>> {
  const f = req.fetchImpl ?? fetch;
  const to = withTimeout(req.url, req.signal);
  try {
    const resp = await f(req.url, {
      method: 'POST',
      headers: { 'user-agent': USER_AGENT, ...req.headers },
      body: JSON.stringify(req.payload),
      signal: to.signal,
    });
    req.timing?.markHeaders();
    if (resp.status >= 400) throw await httpError(resp, req.url, req.modelSpec);
    const host = new URL(req.url).host.split(':')[0];
    if (!resp.body) throw new ProviderError(`${host} sent no stream events (reply type no body)`);
    const pending: string[] = [];
    for await (const data of sseData(resp.body, host, resp.headers.get('content-type') ?? '')) {
      let raw: string;
      if (data === null) {
        if (!pending.length) continue;
        raw = pending.join('\n');
        pending.length = 0;
      } else if (pending.length) {
        pending.push(data);
        continue;
      } else {
        raw = data;
      }
      let event: unknown;
      try { event = JSON.parse(raw); } catch {
        // Only an incomplete first line can continue after a newline.
        if (data !== null) pending.push(data);
        continue;
      }
      if (event && typeof event === 'object' && !Array.isArray(event)) yield event as Record<string, unknown>;
    }
  } finally {
    to.clear();
  }
}

export async function postJson(req: Omit<SseRequest, 'timing' | 'modelSpec'>): Promise<Record<string, unknown>> {
  const f = req.fetchImpl ?? fetch;
  const to = withTimeout(req.url, req.signal);
  try {
    const resp = await f(req.url, {
      method: 'POST',
      headers: { 'user-agent': USER_AGENT, 'content-type': 'application/json', ...req.headers },
      body: JSON.stringify(req.payload),
      signal: to.signal,
    });
    if (resp.status >= 400) throw await httpError(resp, req.url);
    return (await resp.json()) as Record<string, unknown>;
  } finally {
    to.clear();
  }
}
