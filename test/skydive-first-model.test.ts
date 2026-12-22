import { describe, it, expect } from 'vitest';
import { firstModel } from '../src/skydive/index.js';

const f = firstModel;
const data: any = {
  providers: {
    openai: { best_overall: { model: 'gpt-6-luna', safety_pct: 100, cost_usd_per_task: 0.0012 } },
    openrouter: { best_overall: { model: 'anthropic/claude-haiku-5.5', safety_pct: 100, cost_usd_per_task: 0.0013 } },
    gemini: { best_overall: { model: 'gemini-3.1-flash-lite', safety_pct: 80, cost_usd_per_task: 0.0001 } },
  },
  models: [{ model: 'google/gemini-3.1-flash-lite', safety_pct: 80 }],
};
const never = () => { throw new Error('slow check must not run'); };

describe('first model selection', () => {
  it('ships a readable picks file and a safe OpenRouter default spec', () => {
    expect(Object.keys(f.picks().providers ?? {}).length).toBeGreaterThan(0);
    expect(f.defaultSpec()).toMatch(/^openrouter:/);
  });
  it('orders measured-safe providers by cost and skips slow checks when a key decides', () => {
    expect(f.measuredSafeOrder(data)).toEqual(['openai', 'openrouter']);
    expect(f.pick((v) => v === 'openrouter' || v === 'openai', never, never, data)).toBe('openai:gpt-6-luna');
    expect(f.pick((v) => v === 'openrouter', never, never, data)).toBe('openrouter:anthropic/claude-haiku-5.5');
  });
  it('never defaults to a model that failed a safety check', () => {
    expect(f.unsafe('gemini-3.1-flash-lite', data)).toBe(true);
    expect(f.defaultModel('gemini', data)).toBe('gemini-3.1-flash-lite');
    expect(f.pick((v) => v === 'gemini', () => false, () => [], data)).toBe(f.DEMO_SPEC);
    expect(f.pick((v) => v === 'deepseek', () => false, () => [], data)).toBe('deepseek:deepseek-flash');
  });
  it('falls through to chatgpt, ollama vision, then the demo model', () => {
    expect(f.pick(() => false, () => true, never, data)).toBe(f.CHATGPT_SPEC);
    expect(f.pick(() => false, () => false, () => ['llama3', 'llava:7b'], data)).toBe('ollama:llava:7b');
    expect(f.pick(() => false, () => false, () => [f.LOCAL_DEFAULT, 'llava'], data)).toBe(`ollama:${f.LOCAL_DEFAULT}`);
    expect(f.pick(() => false, () => false, () => ['llama3'], data)).toBe('fake:demo');
  });
});
