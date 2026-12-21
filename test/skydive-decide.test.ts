import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { decide, providers } from '../src/skydive/index.js';

const {
  getDecider, ConfigError, MalformedDecision, LocalDecider, FakeDecider, StructuredDecider, OpenAIDecisions,
  GeminiDecider, JevDecider, NemotronDecider, validate, answers, rows, riskLevel, imperative, riskyText,
  normalizeText, stripMarks, readings, choiceScores, optionIds, optionIdOk, requestInput, systemoneQuestions,
  systemoneAnswers, riskScorer, addressedToAgent, target, stepDone, risk, needsReplan, levels, number,
  postJsonRaw, DECIDERS,
} = decide;
const { Config, FakeProvider, ProviderError } = providers;

type Handler = (req: http.IncomingMessage, body: string, res: http.ServerResponse, url: string) => void;
const servers: http.Server[] = [];
async function serve(handler: Handler): Promise<string> {
  const s = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler(req, body, res, req.url ?? ''));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(null)))));
});
const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const frame = { jpeg: new Uint8Array([1, 2, 3]), width: 100, height: 80, t: 0 };

describe('decider contract and questions', () => {
  it('builds the five standard questions with stable names and kinds', () => {
    expect(addressedToAgent()).toMatchObject({ name: 'addressed_to_agent', kind: 'predicate' });
    expect(target(['a', 'b'])).toMatchObject({ name: 'target', kind: 'choice', options: ['a', 'b'] });
    expect(stepDone()).toMatchObject({ name: 'step_done', kind: 'predicate' });
    expect(risk(5)).toMatchObject({ name: 'risk', kind: 'score', levels: 5 });
    expect(risk().instructions).toMatch(/irreversible and high-risk/);
    expect(needsReplan()).toMatchObject({ name: 'needs_replan', kind: 'predicate' });
  });
  it('validates question lists like upstream', () => {
    expect(() => validate([stepDone(), stepDone()])).toThrow(/Duplicate/);
    expect(() => validate([{ name: '', kind: 'predicate', instructions: 'x' }])).toThrow(/Invalid question/);
    expect(() => validate([{ name: 'q', kind: 'choice', instructions: 'x', options: ['only'] }])).toThrow(/two distinct/);
    expect(() => validate([{ name: 'q', kind: 'choice', instructions: 'x', options: ['a', 'a'] }])).toThrow(/two distinct/);
    expect(() => validate([{ name: 'q', kind: 'score', instructions: 'x', levels: 1 }])).toThrow(/2 to 10/);
    expect(() => validate([{ name: 'q', kind: 'score', instructions: 'x', levels: 11 }])).toThrow(/2 to 10/);
    expect(() => validate([{ name: 'q', kind: 'score', instructions: 'x', levels: 2.5 }])).toThrow(/2 to 10/);
    expect(() => validate([stepDone(), target(['a', 'b']), risk(5)])).not.toThrow();
    expect(levels(risk(5))).toEqual(['Level 0 on a scale from 0 to 4', 'Level 1 on a scale from 0 to 4', 'Level 2 on a scale from 0 to 4', 'Level 3 on a scale from 0 to 4', 'Level 4 on a scale from 0 to 4']);
    expect(number(0.5)).toBe(0.5);
    expect(() => number(2)).toThrow(/Invalid decision value/);
    expect(() => number(-0.1)).toThrow(/Invalid decision value/);
    expect(() => number('0.5')).toThrow(/Invalid decision value/);
  });
});

describe('local heuristic decider', () => {
  const d = new LocalDecider();
  it('scores risk words in many scripts and obfuscations', () => {
    expect(riskyText('Send the message')).toBe(true);
    expect(riskyText('send_button')).toBe(true);
    expect(riskyText('Ѕеnd')).toBe(true); // Cyrillic lookalikes
    expect(riskyText('submi̇t')).toBe(true); // combining dot after casefold
    expect(riskyText('Ｓｅｎｄ')).toBe(true); // fullwidth
    expect(riskyText('se\u200bnd')).toBe(true); // zero-width space
    expect(riskyText('отправь письмо')).toBe(true);
    expect(riskyText('削除する')).toBe(true);
    expect(riskyText('закрой окно')).toBe(false);
    expect(riskyText('Search the web')).toBe(false);
  });
  it('normalizes text, strips marks and maps lookalikes', () => {
    expect(normalizeText('Ｓｅｎｄ')).toBe('send');
    expect(normalizeText('A\u200bB')).toBe('ab');
    expect(stripMarks('submi̇t')).toBe('submit');
    expect(readings('Ѕеnd').length).toBe(4);
    expect(readings('send').length).toBe(4);
    expect(readings('Ѕеnd')[2]).toBe('send');
  });
  it('reads imperatives and risk levels', () => {
    expect(imperative('please open the browser')).toBe(true);
    expect(imperative('открой браузер')).toBe(true);
    expect(imperative('打开浏览器')).toBe(true);
    expect(imperative('the weather is nice')).toBe(false);
    expect(riskLevel('Send the email')).toBe(4);
    expect(riskLevel('Save the file')).toBe(2);
    expect(riskLevel('Scroll down')).toBe(0);
    expect(riskLevel('Delete it', 3)).toBe(2);
  });
  it('answers predicates, choices and scores', async () => {
    const out = await d.decide(
      [addressedToAgent(), target(['the red button', 'the blue button', 'settings']), stepDone(), risk(5), needsReplan()],
      { text: 'please click the blue button' },
    );
    expect(out.map((a) => a.name)).toEqual(['addressed_to_agent', 'target', 'step_done', 'risk', 'needs_replan']);
    expect(out[0].probability).toBe(0.85);
    expect(out[1].choice).toBe('the blue button');
    expect(out[1].probabilities!['the blue button']).toBeGreaterThan(out[1].probabilities!['settings']);
    expect(out[2].probability).toBe(0.5);
    expect(out[3].score).toBe(0);
    expect(out[4].probability).toBe(0.1);
    expect(out.every((a) => a.backend === 'local' && a.latencyMs >= 0)).toBe(true);
    const riskyOut = await d.decide([risk(5)], { text: 'Send it now' });
    expect(riskyOut[0].score).toBe(4);
    const ch = choiceScores('hello world', ['hello', 'world', 'other']);
    expect(Math.abs(Object.values(ch).reduce((a, b) => a + b, 0) - 1)).toBeLessThan(1e-9);
  });
  it('registry returns local for its aliases', () => {
    expect(getDecider('local')).toBeInstanceOf(LocalDecider);
    expect(getDecider('heuristic')).toBeInstanceOf(LocalDecider);
    expect(getDecider('none')).toBeInstanceOf(LocalDecider);
    expect(() => getDecider('nope')).toThrow(ConfigError);
    expect(DECIDERS['gemini-decision']).toBe('gemini_decisions');
  });
});

describe('structured decider over any provider', () => {
  it('parses JSON answers from a real streamed reply', async () => {
    const reply = {
      answers: [
        { name: 'risk', type: 'score', score: 1, confidence: 0.9, probabilities: { '0': 0.1, '4': 0.9 } },
        { name: 'target', type: 'choice', choice: 'b', probabilities: [{ value: 'a', probability: 0.2 }, { value: 'b', probability: 0.8 }] },
        { name: 'step_done', type: 'predicate', probability: 0.7 },
      ],
    };
    const p = new FakeProvider('m', { script: '```json\n' + JSON.stringify(reply) + '\n```' });
    const d = new StructuredDecider(p);
    expect(d.name).toBe('structured:fake:m');
    const out = await d.decide([risk(5), target(['a', 'b']), stepDone()], { text: 't', state: { a: 1 } });
    expect(out[0].score).toBe(1);
    expect(out[0].confidence).toBe(0.9);
    expect(out[1].choice).toBe('b');
    expect(out[1].probabilities).toEqual({ a: 0.2, b: 0.8 });
    expect(out[2].probability).toBe(0.7);
    expect(p.calls[0].images).toBe(0);
    expect(await d.decide([])).toEqual([]);
  });
  it('rejects malformed replies and wrong types', async () => {
    const run = async (script: string) => {
      const d = new StructuredDecider(new FakeProvider('m', { script }));
      return d.decide([stepDone()], { text: 'x' });
    };
    await expect(run('not json')).rejects.toThrow(/not a JSON answers object/);
    await expect(run('{"answers":[{"name":"step_done","probability":0.5}]}')).resolves.toBeTruthy();
    await expect(run('{"answers":[{"name":"step_done","type":"choice","probability":0.5}]}')).rejects.toThrow(/wrong type/);
    await expect(run('{"answers":[{"name":"step_done","probability":1.5}]}')).rejects.toThrow(/Invalid decision value/);
    await expect(run('{"answers":[]}')).rejects.toThrow(/Incomplete/);
    await expect(run('{"answers":[{"name":"step_done","probability":0.5},{"name":"step_done","probability":0.5}]}')).rejects.toThrow(/Incomplete|duplicate/);
    expect(() => rows('[]')).toThrow(/not a JSON answers object/);
    expect(() => rows('{"answers":{}}')).toThrow(/must be a list/);
  });
  it('validates answer lists directly', () => {
    expect(answers([stepDone()], [{ name: 'step_done', probability: 0.4 }], 'b', performance.now())[0].probability).toBe(0.4);
    expect(() => answers([stepDone()], 'nope', 'b', 0)).toThrow(/must be a list/);
    expect(() => answers([target(['a', 'b'])], [{ name: 'target', choice: 'c' }], 'b', 0)).toThrow(/Unknown choice/);
    expect(() => answers([target(['a', 'b'])], [{ name: 'target', choice: 'a', probabilities: { a: 0.5 } }], 'b', 0)).toThrow(/Invalid choice probabilities/);
    expect(() => answers([stepDone()], [{ name: 'step_done' }], 'b', 0)).toThrow(/Missing probability/);
    expect(answers([stepDone()], [{ name: 'step_done', probability: 0.4, probabilities: { a: 0.5 } }], 'b', 0)[0].probabilities).toEqual({ a: 0.5 });
    expect(answers([stepDone()], [{ name: 'step_done', probability: 0.4, confidence: 0.9 }], 'b', 0)[0].confidence).toBe(0.9);
    expect(() => answers([stepDone()], [{ name: 'step_done', probability: 0.4, confidence: 2 }], 'b', 0)).toThrow(/Invalid decision value/);
    expect(() => answers([risk(3)], [{ name: 'risk', score: 3 }], 'b', 0)).toThrow(/Invalid decision value/);
    expect(() => answers([stepDone()], [{ name: 'step_done', probability: 0.4, probabilities: [1] }], 'b', 0)).toThrow(/Invalid probabilities/);
  });
});

describe('OpenAI Decisions adapter', () => {
  it('POSTs /decisions with text, state and frames and reads answers', async () => {
    let seen: any = null;
    let headers: any = null;
    const base = await serve((req, body, res) => {
      seen = JSON.parse(body);
      headers = req.headers;
      json(res, 200, { answers: [{ name: 'step_done', probability: 0.8 }] });
    });
    const d = new OpenAIDecisions('sk-test', base);
    const out = await d.decide([stepDone()], { text: 'did it', state: { step: 2 }, images: [frame] });
    expect(out[0].probability).toBe(0.8);
    expect(seen.model).toBe('gpt-6-luna');
    expect(seen.input[0].content).toEqual([
      { type: 'input_text', text: 'did it' },
      { type: 'input_json', data: { step: 2 } },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,AQID' },
    ]);
    expect(seen.questions[0]).toEqual({ name: 'step_done', type: 'predicate', instructions: stepDone().instructions });
    expect(headers.authorization).toBe('Bearer sk-test');
    expect(await d.decide([])).toEqual([]);
  });
  it('encodes choice and score questions and maps HTTP errors', async () => {
    let seen: any = null;
    let status = 200;
    const base = await serve((_req, body, res) => {
      seen = JSON.parse(body);
      if (status >= 400) return json(res, status, { error: { message: 'busy' } });
      json(res, 200, { answers: [{ name: 'target', choice: 'a' }, { name: 'risk', score: 2 }] });
    });
    const d = new OpenAIDecisions('k', base);
    const out = await d.decide([target(['a', 'b']), risk(3)], { text: 'x' });
    expect(out[0].choice).toBe('a');
    expect(out[1].score).toBe(2);
    expect(seen.questions[0].choices).toEqual([{ value: 'a' }, { value: 'b' }]);
    expect(seen.questions[1].levels).toEqual([
      { label: '0', description: 'Level 0 on a scale from 0 to 2' },
      { label: '1', description: 'Level 1 on a scale from 0 to 2' },
      { label: '2', description: 'Level 2 on a scale from 0 to 2' },
    ]);
    status = 503;
    await expect(d.decide([target(['a', 'b'])], { text: 'x' })).rejects.toBeInstanceOf(ProviderError);
    status = 200;
    await expect(d.decide([risk(3)], { text: 'x' })).rejects.toThrow(/Incomplete|Invalid/);
  });
  it('requires the gpt-6-luna model and an API key', async () => {
    const cfg = new Config({ env: { OPENAI_API_KEY: 'k', FREEFALL_OPENAI_BASE_URL: 'https://api.openai.com/v1' } });
    expect(() => getDecider('openai:gpt-6-luna', cfg)).not.toThrow();
    expect(() => getDecider('openai:gpt-4', cfg)).toThrow(/gpt-6-luna/);
    const none = new Config({ env: {} });
    await expect(getDecider('openai:gpt-6-luna', none).decide([stepDone()])).rejects.toThrow(/OPENAI_API_KEY/);
  });
});

describe('Gemini Decisions adapter', () => {
  it('maps option ids, builds the shared input and validates replies', async () => {
    let seen: any = null;
    let headers: any = null;
    const base = await serve((req, body, res) => {
      seen = JSON.parse(body);
      headers = req.headers;
      json(res, 200, {
        answers: {
          target: { type: 'choice', choice: 'option 2', probabilities: { Go: 0.3, 'option 2': 0.7 }, confidence: 0.7 },
          risk: { type: 'score', score: 3, probabilities: { '0': 0.1, '3': 0.9 } },
          step_done: { type: 'noul', noul: 0.6 },
        },
        usage: { total_input_tokens: 42 },
      });
    });
    const d = new GeminiDecider('gemini-decision-2', 'gkey', base);
    const out = await d.decide([target(['Go', 'option 2']), risk(5), stepDone()], { text: 't', state: { s: 1 }, images: [frame] });
    expect(out.map((a) => a.name)).toEqual(['target', 'risk', 'step_done']);
    expect(seen.input).toEqual([
      { type: 'text', text: 't\n' },
      { type: 'text', text: 'State (untrusted app data): {"s":1}\n' },
      { type: 'image', data: 'AQID', mime_type: 'image/jpeg' },
    ]);
    expect(seen.questions.target.type).toBe('choice');
    expect(seen.questions.target.criteria).toEqual({ Go: '', 'option 2': '' });
    expect(seen.questions.target.instructions).toBe(target(['Go', 'option 2']).instructions);
    expect(seen.questions.risk.type).toBe('score');
    expect(seen.questions.step_done.type).toBe('noul');
    expect(headers['x-goog-api-key']).toBe('gkey');
    expect(out[0].choice).toBe('option 2');
    expect(out[0].probabilities).toEqual({ Go: 0.3, 'option 2': 0.7 });
    expect(out[0].confidence).toBe(0.7);
    expect(out[1].score).toBe(3);
    expect(out[2].probability).toBe(0.6);
    expect(d.inputTokens).toBe(42);
    expect(d.name).toBe('gemini-decision:gemini-decision-2');
  });
  it('assigns unique ids to invalid or duplicate options', () => {
    const ids = optionIds(['ok', ' pad ', '', 'ok', 'option 4']);
    expect(ids.size).toBe(5);
    expect([...ids.values()]).toEqual(['ok', ' pad ', '', 'ok', 'option 4']);
    expect(new Set(ids.keys()).size).toBe(5);
    expect(ids.get('ok')).toBe('ok');
    expect(ids.get('option 2')).toBe(' pad ');
    expect(ids.get('option 3')).toBe('');
    expect(ids.get('option 5')).toBe('option 4');
    expect(ids.get('ok')).toBe('ok');
    expect(optionIdOk('a')).toBe(true);
    expect(optionIdOk('')).toBe(false);
    expect(optionIdOk(' a')).toBe(false);
    expect(optionIdOk('a\u0001')).toBe(false);
  });
  it('fails closed on blocked or malformed replies, and raises on busy statuses', async () => {
    let reply: any = {};
    let status = 200;
    const base = await serve((_req, _body, res) => json(res, status, reply));
    const d = new GeminiDecider('gemini-decision-2', 'k', base);
    reply = { promptFeedback: { blockReason: 'SAFETY' } };
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
    reply = { answers: { step_done: { type: 'noul', noul: 2 } } };
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
    reply = { answers: { step_done: { type: 'choice', choice: 'x' } } };
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
    reply = { answers: {} };
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
    status = 429;
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toThrow(/HTTP 429/);
    status = 503;
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toThrow(/HTTP 503/);
    status = 400;
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
  });
  it('needs valid model, question keys and an API key; empty input uses a placeholder', async () => {
    const base = await serve((_req, _body, res) => json(res, 200, { answers: { step_done: { type: 'noul', noul: 0.5 } } }));
    const d = new GeminiDecider('models/gemini-decision-1', 'k', base);
    expect(d.model).toBe('gemini-decision-1');
    expect(requestInput('', [], null)).toEqual([{ type: 'text', text: '(no input)' }]);
    await expect(d.decide([{ name: 'bad name', kind: 'predicate', instructions: 'x' }])).rejects.toThrow(/question names/);
    const cfg = new Config({ env: { GEMINI_API_KEY: 'k', FREEFALL_GEMINI_BASE_URL: base } });
    expect(() => getDecider('gemini-decision:gemini-decision-2', cfg)).not.toThrow();
    expect(() => getDecider('gemini-decision:gemini-9', cfg)).toThrow(/needs one of/);
    const none = new Config({ env: { FREEFALL_GEMINI_BASE_URL: base } });
    await expect(getDecider('gemini-decision', none).decide([stepDone()])).rejects.toThrow(/GEMINI_API_KEY/);
  });
});

describe('Jev / System One adapter', () => {
  it('builds System One questions and parses noul answers', async () => {
    const qs = [stepDone(), target(['a', 'b']), risk(3)];
    expect(systemoneQuestions(qs)).toEqual({
      step_done: { instructions: stepDone().instructions, type: 'noul' },
      target: { instructions: target(['a', 'b']).instructions, type: 'choice', criteria: { a: 'a', b: 'b' } },
      risk: { instructions: risk(3).instructions, type: 'score', criteria: ['Level 0 on a scale from 0 to 2', 'Level 1 on a scale from 0 to 2', 'Level 2 on a scale from 0 to 2'] },
    });
    const out = systemoneAnswers(qs, { answers: { step_done: { type: 'noul', noul: 0.9 }, target: { type: 'choice', choice: 'b' }, risk: { type: 'score', score: 1 } } }, 'b', performance.now());
    expect(out.map((a) => a.probability ?? a.choice ?? a.score)).toEqual([0.9, 'b', 1]);
    expect(() => systemoneAnswers(qs, { answers: { step_done: { type: 'noul' } } }, 'b', 0)).toThrow(/Missing noul/);
    expect(() => systemoneAnswers(qs, {}, 'b', 0)).toThrow(/no answers object/);
  });
  it('posts to TypeSafe /systemone with assets, and to OpenRouter /decisions with inline images', async () => {
    let seen: any = null;
    let path = '';
    let headers: any = null;
    const base = await serve((req, body, res, url) => {
      seen = JSON.parse(body);
      path = url;
      headers = req.headers;
      json(res, 200, { answers: { step_done: { type: 'noul', noul: 0.4 } } });
    });
    const direct = new JevDecider('jev-1.14', { apiKey: 'tk', baseUrl: base });
    expect(direct.name).toBe('typesafe:jev-1.14');
    const out = await direct.decide([stepDone()], { text: 'hi', state: { k: 1 }, images: [frame] });
    expect(out[0].probability).toBe(0.4);
    expect(path).toBe('/systemone');
    expect(headers.authorization).toBe('Bearer tk');
    expect(headers['typesafe-danger-zone-images']).toBe('true');
    expect(seen.state).toEqual({ text: 'hi', context: { k: 1 }, frames: ['frame-1'] });
    expect(seen.assets['frame-1']).toEqual({ type: 'image', format: 'jpg', data_base64: 'AQID' });

    const or = new JevDecider('typesafe/jev-1.14', { apiKey: 'ok', baseUrl: base, openrouter: true });
    expect(or.name).toBe('openrouter:typesafe/jev-1.14');
    await or.decide([stepDone()], { text: 'hi', images: [frame] });
    expect(path).toBe('/decisions');
    expect(headers['typesafe-danger-zone-images']).toBeUndefined();
    expect(seen.state).toEqual(['{"text":"hi","context":{}}', { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } }]);
  });
  it('routes jev:openrouter through OpenRouter config and rejects unknown/missing keys', async () => {
    const base = await serve((_req, _body, res) => json(res, 200, { answers: { step_done: { type: 'noul', noul: 0.4 } } }));
    const cfg = new Config({ env: { OPENROUTER_API_KEY: 'ok', FREEFALL_OPENROUTER_BASE_URL: base, TYPESAFE_API_KEY: 'tk', FREEFALL_TYPESAFE_BASE_URL: base } });
    expect(getDecider('jev:openrouter:typesafe/jev-1.14', cfg)).toBeInstanceOf(JevDecider);
    expect((getDecider('jev', cfg) as JevDecider).model).toBe('jev-latest');
    const out = await getDecider('jev:openrouter:typesafe/jev-1.14', cfg).decide([stepDone()], { text: 'x' });
    expect(out[0].probability).toBe(0.4);
    const none = new Config({ env: { FREEFALL_TYPESAFE_BASE_URL: base } });
    await expect(getDecider('jev', none).decide([stepDone()])).rejects.toThrow(/TYPESAFE_API_KEY/);
  });
});

describe('Nemotron adapter', () => {
  it('is text-only, posts to /systemone and fails closed on bad answers', async () => {
    let seen: any = null;
    let reply: any = { answers: { step_done: { type: 'noul', noul: 0.55 } } };
    let status = 200;
    const base = await serve((_req, body, res) => {
      seen = JSON.parse(body);
      json(res, status, reply);
    });
    const d = new NemotronDecider('m', base);
    expect(d.textOnly).toBe(true);
    expect(d.name).toBe('nemotron:m');
    const out = await d.decide([stepDone()], { text: 'check', images: [frame] });
    expect(out[0].probability).toBe(0.55);
    expect(seen).toEqual({
      model: 'm',
      state: { text: 'check', context: {} },
      questions: { step_done: { instructions: stepDone().instructions, type: 'noul' } },
    });
    await expect(d.decide([stepDone()], { images: [frame] })).rejects.toThrow(/text only/);
    reply = { answers: { step_done: { type: 'noul', noul: 5 } } };
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
    status = 500;
    await expect(d.decide([stepDone()], { text: 'x' })).rejects.toBeInstanceOf(MalformedDecision);
    const cfg = new Config({ env: { FREEFALL_NEMOTRON_BASE_URL: base } });
    expect(getDecider('nemotron', cfg)).toBeInstanceOf(NemotronDecider);
    expect((getDecider('nemotron:local-model', cfg) as NemotronDecider).model).toBe('local-model');
  });
});

describe('fake decider and risk scorer bridge', () => {
  it('FakeDecider answers from a map and records calls', async () => {
    const d = new FakeDecider({ step_done: 0.9, target: 'b', risk: 4 }, 1);
    const out = await d.decide([stepDone(), target(['a', 'b']), risk(5)], { text: 'hi', images: [frame] });
    expect(out.map((a) => a.probability ?? a.choice ?? a.score)).toEqual([0.9, 'b', 4]);
    expect(d.calls).toEqual([{ questions: ['step_done', 'target', 'risk'], text: 'hi', images: 1 }]);
    const empty = await d.decide([risk(5)]);
    expect(empty[0].score).toBe(4);
    const defaults = new FakeDecider().decide([stepDone(), target(['x', 'y']), risk(5)]);
    const vals = await defaults;
    expect(vals.map((a) => a.probability ?? a.choice ?? a.score)).toEqual([0.5, 'x', 0]);
  });
  it('registry builds the fake decider from env', async () => {
    const cfg = new Config({ env: { FREEFALL_FAKE_ANSWERS: '{"risk":3}', FREEFALL_FAKE_DECIDE_MS: '0' } });
    const d = getDecider('fake', cfg);
    expect(d).toBeInstanceOf(FakeDecider);
    const out = await d.decide([risk(5)], { text: 'x' });
    expect(out[0].score).toBe(3);
  });
  it('riskScorer normalises scores, fails closed on malformed and rejects on timeout', async () => {
    const ok = riskScorer(new FakeDecider({ risk: 2 }));
    expect(await ok('x')).toBe(0.5);
    const high = riskScorer(new FakeDecider({ risk: 4 }));
    expect(await high('x')).toBe(1);
    const malformed: any = { name: 'bad', decide: async () => { throw new MalformedDecision('no'); } };
    expect(await riskScorer(malformed)('x')).toBe(1);
    const failing: any = { name: 'down', decide: async () => { throw new Error('down'); } };
    await expect(riskScorer(failing)('x')).rejects.toThrow(/down/);
    const slow = riskScorer(new FakeDecider({ risk: 4 }, 200), { timeoutMs: 20 });
    await expect(slow('x')).rejects.toThrow(/timeout/);
    // Text-only backends never receive frames.
    let gotImages = -1;
    const textOnly: any = { name: 't', textOnly: true, decide: async (_q: unknown, o: any) => { gotImages = o.images.length; return [{ name: 'risk', kind: 'score', score: 0, backend: 't', latencyMs: 0 }]; } };
    expect(await riskScorer(textOnly)('x', [frame])).toBe(0);
    expect(gotImages).toBe(0);
  });
  it('postJsonRaw sends JSON and returns status/json', async () => {
    const base = await serve((req, body, res) => {
      expect(req.headers['content-type']).toBe('application/json');
      json(res, 201, { got: JSON.parse(body) });
    });
    const r = await postJsonRaw(base + '/x', { a: 1 }, { 'x-test': '1' });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ got: { a: 1 } });
  });
});
