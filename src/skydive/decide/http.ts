/**
 * Small POST-JSON helper for the Decisions API adapters (global fetch, no SDKs).
 * Mirrors the pooled-client behaviour of freefall providers/_http.py (MIT).
 */
import { USER_AGENT, timeoutFor } from '../providers/http.js';

export interface PostResult {
  status: number;
  json: () => Promise<unknown>;
}

export async function postJsonRaw(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<PostResult> {
  const f = opts.fetchImpl ?? fetch;
  const ms = opts.timeoutMs ?? timeoutFor(url);
  const timeout = AbortSignal.timeout(ms);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const resp = await f(url, {
    method: 'POST',
    headers: { 'user-agent': USER_AGENT, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  return { status: resp.status, json: () => resp.json() };
}
