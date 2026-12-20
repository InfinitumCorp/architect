/**
 * OpenAI-compatible Chat Completions streaming (Ollama, LM Studio, vLLM, any
 * /v1/chat/completions server). Ported from freefall providers/openai_compatible.py (MIT).
 */
import { CoordinateSpace, modelSpace } from '../commands.js';
import { redactProviderText } from '../redact.js';
import { Config, isLoopback } from './config.js';
import { sseJson } from './http.js';
import { Frame, Message, Provider, ProviderError, StreamOptions, StreamTiming, frameDataUrl } from './types.js';

export const OLLAMA_PORT = 11434;
/** Thinking off on Ollama: both field spellings, whichever the server reads wins. */
export const OLLAMA_THINK_OFF = { reasoning_effort: 'none', think: false } as const;

export function buildPayload(model: string, messages: Message[], images: readonly Frame[], maxTokens: number): Record<string, unknown> {
  const out: { role: string; content: string | Record<string, unknown>[] }[] = messages.map((m) => ({ role: m.role, content: m.content }));
  if (images.length) {
    if (!out.length || out[out.length - 1].role !== 'user') out.push({ role: 'user', content: '' });
    const last = out[out.length - 1];
    const text = last.content as string;
    const parts: Record<string, unknown>[] = images.map((f) => ({ type: 'image_url', image_url: { url: frameDataUrl(f) } }));
    if (text) parts.push({ type: 'text', text });
    last.content = parts;
  }
  return { model, messages: out, stream: true, max_tokens: maxTokens, temperature: 0.2, stream_options: { include_usage: true } };
}

export interface CompatibleOptions {
  vendor?: string;
  thinkOff?: boolean;
  reasoningEffort?: string;
  fetchImpl?: typeof fetch;
}

export class OpenAICompatibleProvider implements Provider {
  supportsImages = true;
  supportsAudioIn = false;
  vendor = 'openai-compatible';
  readonly name: string;
  timing = new StreamTiming();
  coordinateSpace: CoordinateSpace;
  protected thinkOff: boolean;
  protected reasoningEffort: string;
  protected fetchImpl?: typeof fetch;

  constructor(readonly model: string, protected readonly key: string | null, readonly baseUrl: string, opts: CompatibleOptions = {}) {
    if (opts.vendor) this.vendor = opts.vendor;
    this.thinkOff = opts.thinkOff ?? false;
    this.reasoningEffort = (opts.reasoningEffort ?? '').trim();
    this.fetchImpl = opts.fetchImpl;
    this.name = `${this.vendor}:${model}`;
    this.coordinateSpace = modelSpace(model);
  }

  headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.key) h.authorization = `Bearer ${this.key}`;
    return h;
  }

  payload(messages: Message[], images: readonly Frame[], maxTokens: number): Record<string, unknown> {
    const p = buildPayload(this.model, messages, images, maxTokens);
    if (this.thinkOff) Object.assign(p, OLLAMA_THINK_OFF);
    else if (this.reasoningEffort) p.reasoning_effort = this.reasoningEffort;
    return p;
  }

  async *stream(messages: Message[], opts: StreamOptions = {}): AsyncGenerator<string> {
    if (!this.baseUrl) throw new ProviderError(`no base URL for ${this.vendor}`);
    this.timing = new StreamTiming();
    for await (const ev of sseJson({
      url: `${this.baseUrl}/chat/completions`, headers: this.headers(),
      payload: this.payload(messages, opts.images ?? [], opts.maxTokens ?? 800),
      timing: this.timing, modelSpec: this.name, signal: opts.signal, fetchImpl: this.fetchImpl,
    })) {
      if ('error' in ev) {
        const err = ev.error;
        const msg = err && typeof err === 'object' ? String((err as Record<string, unknown>).message ?? '') : String(err);
        throw new ProviderError(`${this.vendor} error: ${redactProviderText(msg).slice(0, 200)}`);
      }
      for (const choice of (ev.choices as Record<string, unknown>[] | undefined) ?? []) {
        const text = ((choice.delta ?? {}) as Record<string, unknown>).content;
        if (typeof text === 'string' && text) { this.timing.markToken(); yield text; }
        if (choice.finish_reason === 'length') this.timing.truncated = true;
      }
      const usage = ev.usage as Record<string, number> | undefined;
      if (usage) { this.timing.inputTokens = usage.prompt_tokens ?? null; this.timing.outputTokens = usage.completion_tokens ?? null; }
    }
    this.timing.markDone();
  }
}

/** The `ollama:` spec, or any compatible spec at Ollama's port on this machine. */
export function isOllama(vendor: string, baseUrl: string): boolean {
  if (vendor === 'ollama') return true;
  try { const u = new URL(baseUrl); return Number(u.port) === OLLAMA_PORT && isLoopback(u.hostname); } catch { return false; }
}

export function create(model: string, config: Config, vendor = 'openai-compatible', fetchImpl?: typeof fetch): OpenAICompatibleProvider {
  const keyVendor = vendor in config.keyEnvs ? vendor : 'openai-compatible';
  const baseUrl = config.baseUrl(vendor);
  const thinkOff = isOllama(vendor, baseUrl) && !config.thinkKept(model);
  return new OpenAICompatibleProvider(model, config.apiKey(keyVendor), baseUrl, { vendor, thinkOff, reasoningEffort: config.reasoningEffort, fetchImpl });
}
