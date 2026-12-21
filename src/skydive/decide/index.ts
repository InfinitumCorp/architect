/**
 * Decider registry. Specs:
 *   local                          offline heuristics (default, no network)
 *   openai:gpt-6-luna              OpenAI Decisions API
 *   gemini-decision[:<model>]      Google Gemini Decisions API (also gemini:gemini-decision-2)
 *   structured:<provider spec>     JSON answers from any provider
 *   jev[:<model>]                  TypeSafe Jev (optional)
 *   jev:openrouter:<model>         Jev through OpenRouter's Decisions API
 *   nemotron[:<model>]             NVIDIA Nemotron 3.5 Decision on your own server (text only)
 * Ported from walidboulanouar/freefall src/freefall/decide/__init__.py (MIT).
 */
import { Config, ConfigError, splitSpec } from '../providers/config.js';
import { Answer, DecideOptions, Decider, MalformedDecision, Question, risk as riskQuestion } from './base.js';
import * as local from './local.js';
import * as fake from './fake.js';
import * as openai from './openaiDecisions.js';
import * as gemini from './geminiDecisions.js';
import * as structured from './structured.js';
import * as jev from './jev.js';
import * as nemotron from './nemotron.js';

export * from './base.js';
export { StructuredDecider, validate, answers, levels, number, rows } from './structured.js';
export { LocalDecider, riskLevel, imperative, riskyText, normalizeText, stripMarks, readings, choiceScores } from './local.js';
export { FakeDecider } from './fake.js';
export { OpenAIDecisions } from './openaiDecisions.js';
export { GeminiDecider, optionIds, optionIdOk, requestInput } from './geminiDecisions.js';
export { JevDecider, systemoneQuestions, systemoneAnswers } from './jev.js';
export { NemotronDecider } from './nemotron.js';
export { postJsonRaw } from './http.js';

export const DECIDERS: Readonly<Record<string, string>> = {
  local: 'local',
  heuristic: 'local',
  none: 'local',
  fake: 'fake',
  openai: 'openai_decisions',
  'openai-decisions': 'openai_decisions',
  decisions: 'openai_decisions',
  'gemini-decision': 'gemini_decisions',
  gemini: 'gemini_decisions',
  structured: 'structured',
  jev: 'jev',
  typesafe: 'jev',
  nemotron: 'nemotron',
};

export function getDecider(spec: string, config: Config = new Config(), fetchImpl?: typeof fetch): Decider {
  const [kind, rest] = splitSpec(spec);
  const mod = DECIDERS[kind];
  if (!mod) throw new ConfigError(`unknown decider '${kind}'; known: ${Object.keys(DECIDERS).sort().join(', ')}`);
  switch (mod) {
    case 'local': return local.create(rest, config);
    case 'fake': return fake.create(rest, config, config.env);
    case 'openai_decisions': return openai.create(rest, config, fetchImpl);
    case 'gemini_decisions': return gemini.create(rest, config, fetchImpl);
    case 'structured': return structured.create(rest, config, fetchImpl);
    case 'jev': return jev.create(rest, config, fetchImpl);
    default: return nemotron.create(rest, config, fetchImpl);
  }
}

export interface RiskScorerOptions {
  /** Score levels sent to the decider (default 5, as upstream risk()). */
  levels?: number;
  /** Hard timeout: on timeout the score is rejected so the gate falls back offline. */
  timeoutMs?: number;
}

/**
 * Bridge a Decider to the safety gate's async risk scorer (0..1). Upstream
 * behaviour: a MalformedDecision fails closed (asks: score 1); a backend that
 * cannot be reached or times out throws so the gate uses its offline reader.
 * A text-only backend never sees a frame; the gate keeps the offline floor.
 */
export function riskScorer(decider: Decider, opts: RiskScorerOptions = {}): (text: string, images?: DecideOptions['images']) => Promise<number> {
  const levels = opts.levels ?? 5;
  const timeoutMs = opts.timeoutMs ?? 4000;
  return async (text, images = []) => {
    const q: Question = riskQuestion(levels);
    const run = decider.decide([q], { text, images: decider.textOnly ? [] : images });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('decider timeout')), timeoutMs); });
    try {
      const [a] = await Promise.race([run, timeout]);
      if (!a || typeof a.score !== 'number' || !Number.isFinite(a.score)) return 1;
      const top = levels - 1;
      return Math.min(1, Math.max(0, a.score / top));
    } catch (e) {
      if (e instanceof MalformedDecision) return 1;
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

export type { Answer, Decider, Question, DecideOptions };
