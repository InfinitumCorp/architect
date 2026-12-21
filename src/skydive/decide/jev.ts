/**
 * Opt-in TypeSafe System One adapter. No network access until decide().
 * Talks to TypeSafe directly (`jev[:<model>]`, POST /systemone) or to the same
 * model through OpenRouter's Decisions API (`jev:openrouter:typesafe/jev-1.14`,
 * POST /decisions).
 * Ported from walidboulanouar/freefall src/freefall/decide/jev.py (MIT).
 */
import { Config, ConfigError } from '../providers/config.js';
import { frameB64 } from '../providers/types.js';
import { Answer, DecideOptions, Decider, Question } from './base.js';
import { postJsonRaw } from './http.js';
import { answers, levels, validate } from './structured.js';

export function systemoneQuestions(questions: readonly Question[]): Record<string, Record<string, unknown>> {
  const items: Record<string, Record<string, unknown>> = {};
  for (const q of questions) {
    const item: Record<string, unknown> = { instructions: q.instructions, type: q.kind };
    if (q.kind === 'predicate') {
      item.type = 'noul';
    } else if (q.kind === 'choice') {
      const criteria: Record<string, string> = {};
      for (const option of q.options ?? []) criteria[option] = option;
      item.criteria = criteria;
    } else {
      item.criteria = levels(q);
    }
    items[q.name] = item;
  }
  return items;
}

/** Answers from a System One reply; throws on malformed input. */
export function systemoneAnswers(questions: readonly Question[], reply: unknown, backend: string, start: number): Answer[] {
  const table = reply && typeof reply === 'object' && !Array.isArray(reply) ? (reply as Record<string, unknown>).answers : null;
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error('System One reply has no answers object');
  const rowsOut: Record<string, unknown>[] = [];
  for (const [name, rowRaw] of Object.entries(table as Record<string, unknown>)) {
    if (!rowRaw || typeof rowRaw !== 'object' || Array.isArray(rowRaw)) throw new Error('Invalid decision answer');
    let row = rowRaw as Record<string, unknown>;
    if (row.type === 'noul') {
      if (!('noul' in row)) throw new Error('Missing noul in decision answer');
      row = { type: 'predicate', probability: row.noul };
    }
    rowsOut.push({ ...row, name });
  }
  return answers(questions, rowsOut, backend, start);
}

export interface JevOptions {
  apiKey?: string | null;
  baseUrl?: string;
  openrouter?: boolean;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export class JevDecider implements Decider {
  readonly name: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly openrouter: boolean;
  constructor(model = 'jev-latest', opts: JevOptions = {}) {
    this.model = model;
    this.baseUrl = (opts.baseUrl || 'https://api.typesafe.ai/v1').replace(/\/+$/, '');
    this.openrouter = opts.openrouter === true;
    this.apiKey = opts.apiKey ?? null;
    this.fetchImpl = opts.fetchImpl;
    this.env = opts.env ?? process.env;
    this.name = this.openrouter ? `openrouter:${model}` : `typesafe:${model}`;
  }
  private readonly apiKey: string | null;
  private readonly fetchImpl?: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    if (!questions.length) return [];
    validate(questions);
    const key = this.apiKey ?? this.env[this.openrouter ? 'OPENROUTER_API_KEY' : 'TYPESAFE_API_KEY'];
    if (!key) throw new ConfigError(`no API key (set ${this.openrouter ? 'OPENROUTER_API_KEY' : 'TYPESAFE_API_KEY'})`);
    const start = performance.now();
    const evidence: Record<string, unknown> = { text: opts.text ?? '', context: opts.state ?? {} };
    const images = opts.images ?? [];
    const body: Record<string, unknown> = {
      model: this.model,
      state: evidence,
      questions: systemoneQuestions(questions),
    };
    let path = 'systemone';
    const headers: Record<string, string> = { authorization: `Bearer ${key}` };
    if (this.openrouter) {
      path = 'decisions';
      body.state = [
        JSON.stringify(evidence),
        ...images.map((f) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frameB64(f)}` } })),
      ];
    } else if (images.length) {
      const assets: Record<string, Record<string, string>> = {};
      let n = 0;
      for (const f of images) {
        const id = `frame-${++n}`;
        assets[id] = { type: 'image', format: 'jpg', data_base64: frameB64(f) };
      }
      evidence.frames = Object.keys(assets);
      body.assets = assets;
      headers['TypeSafe-Danger-Zone-Images'] = 'true';
    }
    const resp = await postJsonRaw(`${this.baseUrl}/${path}`, body, headers, { fetchImpl: this.fetchImpl, timeoutMs: 30_000 });
    if (resp.status >= 400) throw new Error(`Jev Decisions answered HTTP ${resp.status}`);
    return systemoneAnswers(questions, await resp.json(), this.name, start);
  }
}

export function create(model: string, config: Config, fetchImpl?: typeof fetch): JevDecider {
  if (model && model.startsWith('openrouter:')) {
    return new JevDecider(model.slice('openrouter:'.length), {
      apiKey: config.apiKey('openrouter'),
      baseUrl: config.baseUrl('openrouter') || 'https://openrouter.ai/api/v1',
      openrouter: true,
      fetchImpl,
      env: config.env,
    });
  }
  return new JevDecider(model || 'jev-latest', {
    apiKey: config.apiKey('typesafe'),
    baseUrl: config.baseUrlUnchecked('typesafe') || 'https://api.typesafe.ai/v1',
    fetchImpl,
    env: config.env,
  });
}
