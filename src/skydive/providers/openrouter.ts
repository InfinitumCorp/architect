/**
 * OpenRouter and DeepSeek adapters. Ported from freefall providers/openrouter.py
 * and providers/deepseek.py (MIT). OpenRouter: reasoning off for latency; when a
 * model answers "Reasoning is mandatory" the turn is retried once with the lowest
 * effort, raised max_tokens, and remembered for later turns.
 */
import { NORM1000 } from '../commands.js';
import type { Config } from './config.js';
import { OpenAICompatibleProvider } from './openaiCompatible.js';
import { Frame, Message, ProviderError, StreamOptions } from './types.js';

export const REASONING_HEADROOM = 2048;
export const MANDATORY_REASONING = { effort: 'low', exclude: true } as const;

export function reasoningMandatory(exc: unknown): boolean {
  return exc instanceof ProviderError && exc.message.startsWith('HTTP 400 from ') && exc.message.toLowerCase().includes('reasoning is mandatory');
}

export class OpenRouterProvider extends OpenAICompatibleProvider {
  vendor = 'openrouter';
  reasoningRequired = false;

  constructor(model: string, key: string | null, baseUrl: string, fetchImpl?: typeof fetch) {
    super(model, key, baseUrl, { vendor: 'openrouter', fetchImpl });
  }

  headers(): Record<string, string> {
    if (!this.key) throw new ProviderError('no OpenRouter API key (set OPENROUTER_API_KEY)');
    return { ...super.headers(), 'x-title': 'Freefall' };
  }

  payload(messages: Message[], images: readonly Frame[], maxTokens: number): Record<string, unknown> {
    let p: Record<string, unknown>;
    if (this.reasoningRequired) {
      p = super.payload(messages, images, maxTokens + REASONING_HEADROOM);
      p.reasoning = { ...MANDATORY_REASONING };
    } else {
      p = super.payload(messages, images, maxTokens);
      p.reasoning = { enabled: false };
    }
    p.usage = { include: true };
    return p;
  }

  async *stream(messages: Message[], opts: StreamOptions = {}): AsyncGenerator<string> {
    try {
      yield* super.stream(messages, opts);
      return;
    } catch (exc) {
      // An HTTP 400 comes before any text, so nothing was yielded yet.
      if (this.reasoningRequired || !reasoningMandatory(exc)) throw exc;
    }
    this.reasoningRequired = true;
    yield* super.stream(messages, opts);
  }
}

export class DeepSeekProvider extends OpenAICompatibleProvider {
  vendor = 'deepseek';
  constructor(model: string, key: string | null, baseUrl: string, fetchImpl?: typeof fetch) {
    super(model, key, baseUrl, { vendor: 'deepseek', fetchImpl });
    // On the 0-1000 grid deepseek-flash lands on the target; in pixels it misses vertically.
    this.coordinateSpace = NORM1000;
  }
  headers(): Record<string, string> {
    if (!this.key) throw new ProviderError('no DeepSeek API key (set DEEPSEEK_API_KEY)');
    return super.headers();
  }
  payload(messages: Message[], images: readonly Frame[], maxTokens: number): Record<string, unknown> {
    const p = super.payload(messages, images, maxTokens);
    p.thinking = { type: 'disabled' };
    return p;
  }
}

export const createOpenRouter = (model: string, config: Config, fetchImpl?: typeof fetch): OpenRouterProvider =>
  new OpenRouterProvider(model, config.apiKey('openrouter'), config.baseUrl('openrouter'), fetchImpl);
export const createDeepSeek = (model: string, config: Config, fetchImpl?: typeof fetch): DeepSeekProvider =>
  new DeepSeekProvider(model, config.apiKey('deepseek'), config.baseUrl('deepseek'), fetchImpl);
