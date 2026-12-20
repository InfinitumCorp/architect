/** Provider registry: "vendor:model" -> Provider. Ported from freefall providers/__init__.py (MIT). */
import { Config, ConfigError, splitSpec } from './config.js';
import { FakeProvider, DEMO_SCRIPT } from './fake.js';
import { create as createAnthropic } from './anthropic.js';
import { create as createCompatible } from './openaiCompatible.js';
import { createDeepSeek, createOpenRouter } from './openrouter.js';
import { create as createResponses } from './openaiResponses.js';
import type { Provider } from './types.js';

export * from './types.js';
export * from './config.js';
export { FakeProvider, unreliable, DEFAULT_SCRIPT, DEMO_SCRIPT, demoScript } from './fake.js';
export { AnthropicProvider } from './anthropic.js';
export { OpenAICompatibleProvider, isOllama } from './openaiCompatible.js';
export { OpenRouterProvider, DeepSeekProvider, reasoningMandatory } from './openrouter.js';
export { OpenAIResponses } from './openaiResponses.js';
export { safeErrorText, sseJson, postJson } from './http.js';

/** vendor alias -> adapter name */
export const VENDORS: Readonly<Record<string, string>> = {
  openai: 'openai_responses', 'openai-responses': 'openai_responses',
  anthropic: 'anthropic', claude: 'anthropic',
  openrouter: 'openrouter', deepseek: 'deepseek',
  'openai-compatible': 'openai_compatible', ollama: 'openai_compatible', lmstudio: 'openai_compatible', vllm: 'openai_compatible',
  fake: 'fake',
};

export function getProvider(spec: string, config: Config = new Config(), fetchImpl?: typeof fetch): Provider {
  const [vendor, model] = splitSpec(spec);
  const adapter = VENDORS[vendor];
  if (!adapter) throw new ConfigError(`unknown provider vendor '${vendor}'; known: ${Object.keys(VENDORS).sort().join(', ')}`);
  if (!model && vendor !== 'fake') throw new ConfigError(`provider spec '${spec}' needs a model, e.g. ${vendor}:<model>`);
  switch (adapter) {
    case 'openai_responses': return createResponses(model, config, fetchImpl);
    case 'anthropic': return createAnthropic(model, config, fetchImpl);
    case 'openrouter': return createOpenRouter(model, config, fetchImpl);
    case 'deepseek': return createDeepSeek(model, config, fetchImpl);
    case 'openai_compatible': return createCompatible(model, config, vendor, fetchImpl);
    default: return new FakeProvider(model, { script: model === 'demo' ? DEMO_SCRIPT : undefined });
  }
}
export { plannerFromProvider } from './planner.js';
