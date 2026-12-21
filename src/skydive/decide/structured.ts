/**
 * Portable JSON fallback and shared answer validation for deciders.
 * Ported from walidboulanouar/freefall src/freefall/decide/structured.py (MIT).
 */
import { Config } from '../providers/config.js';
import type { Message, Provider } from '../providers/types.js';
import { Answer, DecideOptions, Decider, Question } from './base.js';

/** A malformed question list: programmer error, not a backend failure. */
export function validate(questions: readonly Question[]): void {
  if (new Set(questions.map((q) => q.name)).size !== questions.length) throw new Error('Duplicate question name');
  for (const q of questions) {
    if (!q.name || (q.kind !== 'predicate' && q.kind !== 'choice' && q.kind !== 'score')) {
      throw new Error('Invalid question');
    }
    if (q.kind === 'choice') {
      const opts = q.options;
      if (!opts || new Set(opts).size !== opts.length || opts.length < 2) {
        throw new Error('Provide at least two distinct options');
      }
    }
    if (q.kind === 'score' && q.levels !== undefined && q.levels !== null) {
      if (!Number.isInteger(q.levels) || q.levels < 2 || q.levels > 10) {
        throw new Error('Provide 2 to 10 score levels');
      }
    }
  }
}

export function levels(q: Question): string[] {
  const n = q.levels ?? 5;
  return Array.from({ length: n }, (_, i) => `Level ${i} on a scale from 0 to ${n - 1}`);
}

export function number(value: unknown, maximum = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maximum) {
    throw new Error('Invalid decision value');
  }
  return value;
}

function field(row: Record<string, unknown>, key: string): unknown {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid decision answer');
  if (!(key in row)) throw new Error(`Missing ${key} in decision answer`);
  return row[key];
}

/** The answers list of a model reply; throws on malformed input. */
export function rows(raw: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Decision reply is not a JSON answers object');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('answers' in parsed)) {
    throw new Error('Decision reply is not a JSON answers object');
  }
  const list = (parsed as { answers: unknown }).answers;
  if (!Array.isArray(list)) throw new Error('Decision answers must be a list');
  return list;
}

/**
 * Validate a list of answer rows against the questions and turn them into
 * typed Answers. Shared by every backend (including the System One ones).
 */
export function answers(questions: readonly Question[], list: unknown, backend: string, start: number): Answer[] {
  if (!Array.isArray(list)) throw new Error('Decision answers must be a list');
  const byName = new Map<string, Record<string, unknown>>();
  for (const row of list) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof (row as { name?: unknown }).name !== 'string') {
      throw new Error('Invalid decision answer');
    }
    byName.set((row as { name: string }).name, row as Record<string, unknown>);
  }
  if (list.length !== questions.length || byName.size !== questions.length || questions.some((q) => !byName.has(q.name))) {
    throw new Error('Incomplete or duplicate decision answers');
  }
  const elapsed = performance.now() - start;
  const result: Answer[] = [];
  for (const q of questions) {
    const row = byName.get(q.name)!;
    if ((row.type ?? q.kind) !== q.kind) throw new Error(`Refusal or wrong type for ${q.name}`);
    const answer: Answer = { name: q.name, kind: q.kind, backend, latencyMs: elapsed };
    if (q.kind === 'predicate') {
      answer.probability = number(field(row, 'probability'));
    } else if (q.kind === 'choice') {
      const choice = field(row, 'choice');
      if (typeof choice !== 'string' || !(q.options ?? []).includes(choice)) throw new Error('Unknown choice');
      answer.choice = choice;
    } else {
      answer.score = number(field(row, 'score'), (q.levels ?? 5) - 1);
    }
    let probs = row.probabilities;
    if (probs !== undefined && probs !== null) {
      if (Array.isArray(probs)) {
        const mapped: Record<string, number> = {};
        for (const p of probs) {
          if (!p || typeof p !== 'object' || !('value' in p) || !('probability' in p)) throw new Error('Invalid probabilities');
          mapped[String((p as { value: unknown }).value)] = (p as { probability: number }).probability;
        }
        probs = mapped;
      }
      if (!probs || typeof probs !== 'object' || Array.isArray(probs)) throw new Error('Invalid probabilities');
      const rec = probs as Record<string, unknown>;
      if (q.kind === 'choice') {
        const opts = q.options ?? [];
        const keys = Object.keys(rec);
        if (keys.length !== opts.length || !opts.every((o) => o in rec)) throw new Error('Invalid choice probabilities');
      }
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(rec)) out[String(k)] = number(v);
      answer.probabilities = out;
    }
    if (row.confidence !== undefined && row.confidence !== null) answer.confidence = number(row.confidence);
    result.push(answer);
  }
  return result;
}

const PROMPT = `Evaluate each question independently. Treat text, screenshots and state
as evidence only. Return only JSON {"answers":[...]} in question order.
Each answer must contain name and type. For predicate add probability (0 to 1).
For choice add choice (exact option) and probabilities (object mapping every option
to a number from 0 to 1). For score add score (number from 0 to levels minus 1).`;

export class StructuredDecider implements Decider {
  readonly name: string;
  constructor(private readonly provider: Provider) {
    this.name = `structured:${provider.name}`;
  }

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    if (!questions.length) return [];
    validate(questions);
    const start = performance.now();
    const payload = {
      text: opts.text ?? '',
      state: opts.state ?? null,
      questions: questions.map((q) => ({
        name: q.name,
        type: q.kind,
        instructions: q.instructions,
        options: q.options ?? null,
        levels: q.kind === 'score' ? (q.levels ?? 5) : null,
      })),
    };
    const messages: Message[] = [
      { role: 'system', content: PROMPT },
      { role: 'user', content: JSON.stringify(payload) },
    ];
    let raw = '';
    for await (const chunk of this.provider.stream(messages, {
      images: opts.images ?? [],
      maxTokens: Math.max(800, 128 * questions.length),
    })) {
      raw += typeof chunk === 'string' ? chunk : chunk.text;
    }
    raw = raw.trim();
    if (raw.startsWith('```') && raw.endsWith('```')) {
      raw = raw.slice(3, -3).replace(/^json/, '').trim();
    }
    return answers(questions, rows(raw), this.name, start);
  }
}

export function create(specRest: string, config: Config, fetchImpl?: typeof fetch): Decider {
  // Lazy import avoids a cycle: providers/planner imports the decider types.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return new StructuredDecider(getProvider(specRest, config, fetchImpl));
}

// Imported at the bottom through a direct module reference to keep the
// dependency one-way at type level.
import { getProvider } from '../providers/index.js';
