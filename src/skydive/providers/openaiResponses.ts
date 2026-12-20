/** OpenAI Responses SSE endpoint. Ported from freefall providers/openai_responses.py (MIT). */
import type { Config } from './config.js';
import { safeErrorText, sseData } from './http.js';
import { Frame, Message, Provider, ProviderError, StreamOptions, StreamTiming, ToolSpec, frameDataUrl, parseRetryAfter } from './types.js';

export function inputs(messages: Message[], images: readonly Frame[]): Record<string, unknown>[] {
  const items: { role: string; content: string | Record<string, unknown>[] }[] = messages.map((m) => ({ role: m.role, content: m.content }));
  if (images.length) {
    if (!items.length || items[items.length - 1].role !== 'user') items.push({ role: 'user', content: '' });
    const last = items[items.length - 1];
    const text = last.content as string;
    last.content = [...(text ? [{ type: 'input_text', text }] : []), ...images.map((f) => ({ type: 'input_image', image_url: frameDataUrl(f) }))];
  }
  return items;
}

function eventReason(event: Record<string, unknown>): string {
  let err: unknown = event.error;
  if (!err || typeof err !== 'object') {
    const r = event.response as Record<string, unknown> | undefined;
    err = r && typeof r === 'object' ? (r.error ?? r.incomplete_details) : null;
  }
  if (!err || typeof err !== 'object') return '';
  const text = safeErrorText(JSON.stringify({ error: err }), 200);
  return text ? `: ${text}` : '';
}

export class OpenAIResponses implements Provider {
  supportsImages = true;
  supportsAudioIn = false;
  readonly name: string;
  timing = new StreamTiming();
  readonly baseUrl: string;
  constructor(readonly model = 'gpt-6-luna', private readonly key: string | null = null, baseUrl = 'https://api.openai.com/v1', private readonly fetchImpl?: typeof fetch) {
    this.name = `openai:${model}`;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async *stream(messages: Message[], opts: StreamOptions = {}): AsyncGenerator<string> {
    this.timing = new StreamTiming();
    const body: Record<string, unknown> = { model: this.model, input: inputs(messages, opts.images ?? []), stream: true, store: false, max_output_tokens: opts.maxTokens ?? 800 };
    const tools: readonly ToolSpec[] = opts.tools ?? [];
    if (tools.length) body.tools = tools.map((t) => ({ type: 'function', ...t }));
    if (!this.key) throw new ProviderError('no OpenAI API key (set OPENAI_API_KEY)');
    const f = this.fetchImpl ?? fetch;
    const host = new URL(this.baseUrl).host.split(':')[0];
    const resp = await f(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal ?? AbortSignal.timeout(60_000),
    });
    this.timing.markHeaders();
    if (!resp.ok) {
      const reason = safeErrorText(await resp.text(), 200);
      throw new ProviderError(`HTTP ${resp.status} from ${host}${reason ? `: ${reason}` : ''}`, { status: resp.status, retryAfter: parseRetryAfter(resp.headers.get('retry-after')) });
    }
    if (!resp.body) throw new ProviderError(`${host} sent no stream events (reply type no body)`);
    for await (const data of sseData(resp.body, host, resp.headers.get('content-type') ?? '')) {
      if (data === null) continue;
      let event: Record<string, unknown>;
      try { event = JSON.parse(data); } catch { throw new ProviderError(`${host} sent a reply that is not valid JSON`); }
      const kind = event && typeof event === 'object' ? event.type : null;
      if (kind === 'response.output_text.delta') {
        this.timing.markToken();
        yield String(event.delta);
      } else if (kind === 'response.completed') {
        this.timing.markDone();
        const usage = (((event.response ?? {}) as Record<string, unknown>).usage ?? {}) as Record<string, number>;
        this.timing.inputTokens = usage.input_tokens ?? null;
        this.timing.outputTokens = usage.output_tokens ?? null;
        return;
      } else if (kind === 'error' || kind === 'response.failed' || kind === 'response.incomplete' || kind === 'response.refusal.done') {
        throw new ProviderError(`OpenAI Responses: ${String(kind)}${eventReason(event)}`);
      }
    }
    throw new ProviderError('Responses stream ended prematurely');
  }
}

export const create = (model: string, config: Config, fetchImpl?: typeof fetch): OpenAIResponses =>
  new OpenAIResponses(model, config.apiKey('openai'), config.baseUrl('openai') || 'https://api.openai.com/v1', fetchImpl);
