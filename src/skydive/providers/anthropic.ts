/** Anthropic Messages API (streaming SSE). Ported from freefall providers/anthropic.py (MIT). */
import { sseJson } from './http.js';
import {
  Frame, Message, Provider, ProviderError, StreamOptions, StreamTiming, frameB64, frameMime,
} from './types.js';
import type { Config } from './config.js';

export const API_VERSION = '2023-06-01';

type Block = Record<string, unknown>;

export function buildPayload(model: string, messages: Message[], images: readonly Frame[], maxTokens: number): Record<string, unknown> {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const convo: { role: string; content: Block[] }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    convo.push({ role: m.role, content: [{ type: 'text', text: m.content }] });
  }
  if (images.length) {
    if (!convo.length || convo[convo.length - 1].role !== 'user') convo.push({ role: 'user', content: [] });
    const blocks: Block[] = images.map((f) => ({ type: 'image', source: { type: 'base64', media_type: frameMime(f), data: frameB64(f) } }));
    const last = convo[convo.length - 1];
    // Images before the text of the last user turn, as Anthropic recommends.
    last.content = [...blocks, ...last.content];
  }
  const payload: Record<string, unknown> = { model, max_tokens: maxTokens, messages: convo, stream: true };
  if (system) payload.system = system;
  return payload;
}

export class AnthropicProvider implements Provider {
  supportsImages = true;
  supportsAudioIn = false;
  readonly name: string;
  timing = new StreamTiming();
  constructor(readonly model: string, private readonly key: string | null, readonly baseUrl: string, private readonly fetchImpl?: typeof fetch) {
    this.name = `anthropic:${model}`;
  }

  async *stream(messages: Message[], opts: StreamOptions = {}): AsyncGenerator<string> {
    if (!this.key) throw new ProviderError('no Anthropic API key (set ANTHROPIC_API_KEY)');
    this.timing = new StreamTiming();
    const headers = { 'x-api-key': this.key, 'anthropic-version': API_VERSION, 'content-type': 'application/json' };
    const payload = buildPayload(this.model, messages, opts.images ?? [], opts.maxTokens ?? 800);
    for await (const ev of sseJson({ url: `${this.baseUrl}/messages`, headers, payload, timing: this.timing, modelSpec: this.name, signal: opts.signal, fetchImpl: this.fetchImpl })) {
      const kind = ev.type;
      if (kind === 'content_block_delta') {
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (!delta || typeof delta !== 'object') throw new ProviderError('Anthropic sent an invalid content block delta');
        if (delta.type !== 'text_delta') continue;
        if (typeof delta.text !== 'string') throw new ProviderError('Anthropic sent an invalid content block delta');
        if (delta.text) { this.timing.markToken(); yield delta.text; }
      } else if (kind === 'message_start') {
        const usage = ((ev.message as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, number>;
        this.timing.inputTokens = usage.input_tokens ?? null;
      } else if (kind === 'message_delta') {
        this.timing.outputTokens = ((ev.usage ?? {}) as Record<string, number>).output_tokens ?? null;
        if (((ev.delta ?? {}) as Record<string, unknown>).stop_reason === 'max_tokens') this.timing.truncated = true;
      } else if (kind === 'error') {
        throw new ProviderError(`Anthropic error: ${String(((ev.error ?? {}) as Record<string, unknown>).type ?? 'unknown')}`);
      } else if (kind === 'message_stop') {
        this.timing.markDone();
        return;
      }
    }
    throw new ProviderError('Anthropic stream ended before message_stop');
  }
}

export function create(model: string, config: Config, fetchImpl?: typeof fetch): AnthropicProvider {
  return new AnthropicProvider(model, config.apiKey('anthropic'), config.baseUrl('anthropic'), fetchImpl);
}
