/**
 * Google Gemini Decision models on the Decisions API (`gemini-decision[:<model>]`).
 * Ported from walidboulanouar/freefall src/freefall/decide/gemini_decisions.py (MIT).
 *
 * One POST /decisions per shared observation:
 *   {"model": "gemini-decision-2",
 *    "input": [{"type":"text","text":...},{"type":"image","data":<b64>,"mime_type":"image/jpeg"}],
 *    "questions": {"<key>": {"type": "noul"|"choice"|"score", "instructions": ..., "criteria": ...}}}
 * Reply `answers` is keyed by question key: noul -> `noul` (P(true)) and
 * `confidence`; choice -> `choice` (option id), `probabilities`, `confidence`;
 * score -> `score` (expected level), `probabilities` per level index.
 *
 * A reply with nothing usable raises MalformedDecision so the safety gate
 * asks instead of falling back to the offline check. A busy/rate-limited
 * server (408/429/5xx) is a failed decider. Errors never echo the body, URL
 * or key.
 */
import { Config, ConfigError } from '../providers/config.js';
import { Frame, frameB64, frameMime } from '../providers/types.js';
import { Answer, DecideOptions, Decider, MalformedDecision, Question } from './base.js';
import { postJsonRaw } from './http.js';
import { answers, levels, validate } from './structured.js';

export const MODEL = 'gemini-decision-2';
export const MODELS = ['gemini-decision-2', 'gemini-decision-1'] as const;

const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A choice option id the API accepts: non-empty, no control characters, trimmed. */
export function optionIdOk(option: string): boolean {
  if (!option || option !== option.trim()) return false;
  for (const ch of option) {
    const c = ch.codePointAt(0)!;
    if (c < 32 || c === 127) return false;
  }
  return true;
}

/** Option id -> option. The option itself when valid, else `option N`. */
export function optionIds(options: readonly string[]): Map<string, string> {
  const ids = new Map<string, string>();
  options.forEach((option, i) => {
    let oid = optionIdOk(option) && !ids.has(option) ? option : `option ${i + 1}`;
    while (ids.has(oid)) oid += '*';
    ids.set(oid, option);
  });
  return ids;
}

export function question(q: Question): Record<string, unknown> {
  const item: Record<string, unknown> = { type: q.kind === 'predicate' ? 'noul' : q.kind, instructions: q.instructions };
  if (q.kind === 'choice') {
    const criteria: Record<string, string> = {};
    for (const [oid, option] of optionIds(q.options ?? [])) criteria[oid] = oid === option ? '' : option;
    item.criteria = criteria;
  } else if (q.kind === 'score') {
    item.criteria = levels(q);
  }
  return item;
}

/** The shared input: text, state as text, then frames. */
export function requestInput(text: string, images: readonly Frame[], state: Record<string, unknown> | null | undefined): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  if (text) blocks.push({ type: 'text', text: text + '\n' });
  if (state !== undefined && state !== null) {
    blocks.push({ type: 'text', text: 'State (untrusted app data): ' + JSON.stringify(state) + '\n' });
  }
  for (const frame of images) blocks.push({ type: 'image', data: frameB64(frame), mime_type: frameMime(frame) });
  if (!blocks.length) blocks.push({ type: 'text', text: '(no input)' });
  return blocks;
}

/** The reply's answers as rows for structured.answers; throws when malformed. */
export function rows(questions: readonly Question[], reply: unknown): Record<string, unknown>[] {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('Decision reply is not an object');
  const r = reply as Record<string, any>;
  const feedback = r.prompt_feedback ?? r.promptFeedback;
  if (feedback && typeof feedback === 'object' && (feedback.block_reason || feedback.blockReason)) {
    throw new Error('Gemini blocked the decision input');
  }
  const table = r.answers;
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error('Decision reply has no answers object');
  const byName = new Map(questions.map((q) => [q.name, q]));
  const out: Record<string, unknown>[] = [];
  for (const [name, rowRaw] of Object.entries(table as Record<string, unknown>)) {
    const q = byName.get(name);
    if (!q || !rowRaw || typeof rowRaw !== 'object' || Array.isArray(rowRaw)) throw new Error('Invalid decision answer');
    const row = rowRaw as Record<string, any>;
    const kind = row.type;
    const item: Record<string, unknown> = { name };
    if (q.kind === 'predicate') {
      if (kind !== 'noul' || !('noul' in row)) throw new Error('Missing noul in decision answer');
      item.type = 'predicate';
      item.probability = row.noul;
    } else if (q.kind === 'choice') {
      if (kind !== 'choice') throw new Error('Wrong answer type');
      const ids = optionIds(q.options ?? []);
      const choice = row.choice;
      if (typeof choice !== 'string' || !ids.has(choice)) throw new Error('Unknown choice');
      item.type = 'choice';
      item.choice = ids.get(choice);
      const probs = row.probabilities;
      if (probs !== undefined && probs !== null) {
        if (typeof probs !== 'object' || Array.isArray(probs) || Object.keys(probs).length !== ids.size || ![...ids.keys()].every((k) => k in probs)) {
          throw new Error('Invalid choice probabilities');
        }
        const mapped: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(probs as Record<string, unknown>)) mapped[ids.get(k)!] = v;
        item.probabilities = mapped;
      }
    } else {
      if (kind !== 'score' || !('score' in row)) throw new Error('Missing score in decision answer');
      item.type = 'score';
      item.score = row.score;
      const probs = row.probabilities;
      if (probs !== undefined && probs !== null) {
        if (typeof probs !== 'object' || Array.isArray(probs)) throw new Error('Invalid score probabilities');
        const mapped: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(probs as Record<string, unknown>)) mapped[String(k)] = v;
        item.probabilities = mapped;
      }
    }
    if (row.confidence !== undefined && row.confidence !== null) item.confidence = row.confidence;
    out.push(item);
  }
  return out;
}

export class GeminiDecider implements Decider {
  readonly name: string;
  readonly baseUrl: string;
  inputTokens = 0;
  readonly model: string;
  constructor(
    model: string = MODEL,
    private readonly apiKey: string | null = null,
    baseUrl = '',
    private readonly fetchImpl?: typeof fetch,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.model = model.replace(/^models\//, '');
    this.baseUrl = (baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
    this.name = `gemini-decision:${this.model}`;
  }

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    if (!questions.length) return [];
    validate(questions);
    for (const q of questions) {
      if (!KEY_RE.test(q.name)) throw new ConfigError('Gemini Decisions needs question names of 1 to 64 letters, digits, _ or -');
    }
    const key = this.apiKey ?? this.env.GEMINI_API_KEY ?? this.env.GOOGLE_API_KEY;
    if (!key) throw new ConfigError('no Gemini API key (set GEMINI_API_KEY)');
    const start = performance.now();
    const qmap: Record<string, unknown> = {};
    for (const q of questions) qmap[q.name] = question(q);
    const body = {
      model: this.model,
      input: requestInput(opts.text ?? '', opts.images ?? [], opts.state),
      questions: qmap,
    };
    const resp = await postJsonRaw(`${this.baseUrl}/decisions`, body, { 'x-goog-api-key': key }, { fetchImpl: this.fetchImpl, timeoutMs: 30_000 });
    if (resp.status === 408 || resp.status === 429 || resp.status >= 500) {
      throw new Error(`Gemini Decisions answered HTTP ${resp.status}`);
    }
    if (resp.status >= 400) throw new MalformedDecision(`Gemini Decisions answered HTTP ${resp.status}`);
    let reply: unknown;
    try {
      reply = await resp.json();
      const result = answers(questions, rows(questions, reply), this.name, start);
      const usage = (reply as Record<string, any>)?.usage;
      if (usage && typeof usage === 'object' && Number.isInteger(usage.total_input_tokens)) {
        this.inputTokens += usage.total_input_tokens;
      }
      return result;
    } catch (e) {
      if (e instanceof MalformedDecision) throw e;
      throw new MalformedDecision('Gemini Decisions sent no usable answers');
    }
  }
}

export function create(model: string, config: Config, fetchImpl?: typeof fetch): GeminiDecider {
  const m = model || MODEL;
  const bare = m.replace(/^models\//, '');
  if (!(MODELS as readonly string[]).includes(bare)) throw new ConfigError(`gemini-decision needs one of ${MODELS.join(', ')}`);
  return new GeminiDecider(m, config.apiKey('gemini'), config.baseUrl('gemini'), fetchImpl, config.env);
}
