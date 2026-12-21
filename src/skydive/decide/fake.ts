/**
 * Scripted decider for tests: answers come from a map, calls are recorded.
 * Ported from walidboulanouar/freefall src/freefall/decide/fake.py (MIT).
 */
import { Answer, DecideOptions, Decider, Question } from './base.js';

export type FakeAnswerValue = number | string;

export class FakeDecider implements Decider {
  readonly name = 'fake';
  answers: Record<string, FakeAnswerValue>;
  delayMs: number;
  calls: { questions: string[]; text: string; images: number }[] = [];

  constructor(answers: Record<string, FakeAnswerValue> = {}, delayMs = 0) {
    this.answers = answers;
    this.delayMs = delayMs;
  }

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    this.calls.push({ questions: questions.map((q) => q.name), text: opts.text ?? '', images: (opts.images ?? []).length });
    if (this.delayMs > 0) await new Promise<void>((r) => setTimeout(r, this.delayMs));
    return questions.map((q) => {
      const v = this.answers[q.name];
      const a: Answer = { name: q.name, kind: q.kind, backend: this.name, latencyMs: 0 };
      if (q.kind === 'predicate') a.probability = v === undefined ? 0.5 : Number(v);
      else if (q.kind === 'choice') a.choice = v === undefined ? ((q.options ?? [])[0] ?? null) : String(v);
      else a.score = v === undefined ? 0.0 : Number(v);
      return a;
    });
  }
}

/** Offline benchmarks can set FREEFALL_FAKE_ANSWERS (JSON map) and FREEFALL_FAKE_DECIDE_MS. */
export function create(_specRest?: string, _config?: unknown, env: NodeJS.ProcessEnv = process.env): FakeDecider {
  let answers: Record<string, FakeAnswerValue> = {};
  try {
    answers = JSON.parse(env.FREEFALL_FAKE_ANSWERS || '{}') ?? {};
  } catch {
    answers = {};
  }
  const delay = Number(env.FREEFALL_FAKE_DECIDE_MS || 0) || 0;
  return new FakeDecider(answers, delay);
}
