/**
 * OpenAI Decisions API adapter: one POST /decisions per shared observation.
 * Ported from walidboulanouar/freefall src/freefall/decide/openai_decisions.py (MIT).
 */
import { Config, ConfigError } from '../providers/config.js';
import { ProviderError, frameDataUrl } from '../providers/types.js';
import { Answer, DecideOptions, Decider, Question } from './base.js';
import { postJsonRaw } from './http.js';
import { answers, levels, validate } from './structured.js';

export const MODEL = 'gpt-6-luna';

export function question(q: Question): Record<string, unknown> {
  const item: Record<string, unknown> = { name: q.name, type: q.kind, instructions: q.instructions };
  if (q.kind === 'choice') item.choices = (q.options ?? []).map((value) => ({ value }));
  else if (q.kind === 'score') item.levels = levels(q).map((label, i) => ({ label: String(i), description: label }));
  return item;
}

export class OpenAIDecisions implements Decider {
  readonly name = `openai:${MODEL}`;
  readonly baseUrl: string;
  constructor(
    private readonly apiKey: string | null = null,
    baseUrl = 'https://api.openai.com/v1',
    private readonly fetchImpl?: typeof fetch,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    if (!questions.length) return [];
    validate(questions);
    const start = performance.now();
    const parts: Record<string, unknown>[] = [];
    if (opts.text) parts.push({ type: 'input_text', text: opts.text });
    if (opts.state !== undefined && opts.state !== null) parts.push({ type: 'input_json', data: opts.state });
    for (const f of opts.images ?? []) parts.push({ type: 'input_image', image_url: frameDataUrl(f) });
    const body = {
      model: MODEL,
      input: [{ role: 'user', content: parts }],
      questions: questions.map(question),
    };
    const key = this.apiKey ?? this.env.OPENAI_API_KEY;
    if (!key) throw new ConfigError('no OpenAI API key (set OPENAI_API_KEY)');
    const resp = await postJsonRaw(`${this.baseUrl}/decisions`, body, { authorization: `Bearer ${key}` }, { fetchImpl: this.fetchImpl, timeoutMs: 30_000 });
    // A busy, rate-limited or down server is a failed decider, like upstream
    // raise_for_status(), not a malformed answer.
    if (resp.status >= 400) throw new ProviderError(`OpenAI Decisions answered HTTP ${resp.status}`, { status: resp.status });
    const reply = (await resp.json()) as Record<string, unknown>;
    return answers(questions, reply?.answers, this.name, start);
  }
}

export function create(model: string, config: Config, fetchImpl?: typeof fetch): OpenAIDecisions {
  if (model && model !== MODEL) throw new ConfigError(`Decisions requires ${MODEL}`);
  return new OpenAIDecisions(config.apiKey('openai'), config.baseUrl('openai') || 'https://api.openai.com/v1', fetchImpl, config.env);
}
