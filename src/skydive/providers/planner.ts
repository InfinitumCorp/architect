/**
 * Bridge from a streaming Provider to the Brain's Planner: the system prompt
 * for the run's mode and coordinate space, then the task, the turn number and
 * the executor's feedback from earlier turns (this port has no screenshots;
 * the client supplies feedback strings instead).
 */
import type { Planner, PlanRequest, Mode } from '../brain.js';
import { systemPrompt } from '../prompt.js';
import type { CoordinateSpace } from '../commands.js';
import type { Provider } from './types.js';

export interface ProviderPlannerOptions {
  mode?: Mode;
  space?: CoordinateSpace;
  platform?: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

export function plannerFromProvider(provider: Provider, opts: ProviderPlannerOptions = {}): Planner {
  const system = systemPrompt(opts.space ?? 'pixels', { platform: opts.platform, guide: opts.mode === 'guide' });
  return (req: PlanRequest) => {
    const user = [`Task: ${req.task}`, `Turn ${req.turn}. Screen is ${req.width}x${req.height}.`];
    if (req.feedback.length) user.push('Feedback from your last commands:', ...req.feedback.map((f) => `- ${f}`));
    return provider.stream(
      [{ role: 'system', content: system }, { role: 'user', content: user.join('\n') }],
      { maxTokens: opts.maxTokens ?? 800, signal: opts.signal },
    );
  };
}
