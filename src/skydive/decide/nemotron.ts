/**
 * NVIDIA Nemotron 3.5 Decision on your own vLLM or SGLang server (`nemotron[:<model>]`).
 * The same System One request as Jev (POST /systemone), with no key. The model
 * reads text only, so frames are never sent; `textOnly` keeps the safety
 * gate's offline check as a floor.
 * A reply that is not a complete, well-formed answer set raises
 * MalformedDecision, and the safety gate asks. A server that cannot be
 * reached or times out is a failed decider. No key is sent or read, and
 * errors never echo the reply body or the URL.
 * Ported from walidboulanouar/freefall src/freefall/decide/nemotron.py (MIT).
 */
import { Config } from '../providers/config.js';
import { Answer, DecideOptions, Decider, MalformedDecision, Question } from './base.js';
import { postJsonRaw } from './http.js';
import { systemoneAnswers, systemoneQuestions } from './jev.js';
import { validate } from './structured.js';

export const MODEL = 'nvidia/NVIDIA-Nemotron-3.5-Decision-8B-NVFP4';

export class NemotronDecider implements Decider {
  readonly textOnly = true;
  readonly name: string;
  readonly baseUrl: string;
  readonly model: string;
  constructor(model = MODEL, baseUrl = 'http://127.0.0.1:8000/v1', private readonly fetchImpl?: typeof fetch) {
    this.model = model;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.name = `nemotron:${model}`;
  }

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    if (!questions.length) return [];
    validate(questions);
    const text = opts.text ?? '';
    const images = opts.images ?? [];
    if (images.length && !text && !opts.state) {
      throw new Error('Nemotron Decision reads text only and got only a screenshot');
    }
    const start = performance.now();
    const body = {
      model: this.model,
      state: { text, context: opts.state ?? {} },
      questions: systemoneQuestions(questions),
    };
    const resp = await postJsonRaw(`${this.baseUrl}/systemone`, body, {}, { fetchImpl: this.fetchImpl, timeoutMs: 10_000 });
    if (resp.status >= 400) throw new MalformedDecision(`Nemotron server answered HTTP ${resp.status}`);
    try {
      return systemoneAnswers(questions, await resp.json(), this.name, start);
    } catch {
      throw new MalformedDecision('Nemotron server sent no usable answers');
    }
  }
}

export function create(model: string, config: Config, fetchImpl?: typeof fetch): NemotronDecider {
  return new NemotronDecider(model || MODEL, config.baseUrlUnchecked('nemotron') || 'http://127.0.0.1:8000/v1', fetchImpl);
}
