import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  providers, Brain, DryRunSink,
} from '../src/skydive/index.js';

const {
  Config, ConfigError, ProviderError, getProvider, FakeProvider, unreliable, splitSpec, checkBaseUrl, isLoopback,
  blipDelay, nextStep, parseRetryAfter, unreadableReply, safeErrorText, plannerFromProvider, StreamTiming,
} = providers;

type Handler = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
const servers: http.Server[] = [];
async function serve(handler: Handler): Promise<string> {
  const s = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler(req, body, res));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(null)))));
});
const sse = (res: http.ServerResponse, events: unknown[], split = false) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) {
    const line = `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`;
    if (split) { res.write(line.slice(0, 9)); res.write(line.slice(9)); } else res.write(line);
  }
  res.end();
};
const collect = async (it: AsyncIterable<unknown>) => { let s = ''; for await (const x of it) s += String(x); return s; };
const frame = { jpeg: new Uint8Array([1, 2, 3]), width: 1280, height: 800, t: 0 };

describe('config', () => {
  it('splits specs, finds keys in order, strips trailing slash', () => {
    expect(splitSpec('OpenRouter:google/gemini-2.5-flash')).toEqual(['openrouter', 'google/gemini-2.5-flash']);
    expect(splitSpec('fake')).toEqual(['fake', '']);
    const c = new Config({ env: { CLAUDE_API_KEY: 'k2', FREEFALL_OPENAI_BASE_URL: 'https://x.example/v1/' } });
    expect(c.apiKey('anthropic')).toBe('k2');
    expect(c.apiKeySource('anthropic')).toBe('CLAUDE_API_KEY');
    expect(c.apiKey('openai')).toBeNull();
    expect(c.baseUrl('openai')).toBe('https://x.example/v1');
  });
  it('refuses base URLs that would leak keys', () => {
    expect(() => checkBaseUrl('x', 'http://example.com/v1', {})).toThrow(/cleartext/);
    expect(() => checkBaseUrl('x', 'https://u:p@example.com', {})).toThrow(/credentials/);
    expect(() => checkBaseUrl('x', 'ftp://example.com', {})).toThrow(/http/);
    expect(() => checkBaseUrl('x', 'nope', {})).toThrow(/not a valid URL/);
    expect(() => checkBaseUrl('x', 'http://example.com', { FREEFALL_ALLOW_CLEARTEXT_BASE_URL: '1' })).not.toThrow();
    expect(() => checkBaseUrl('x', 'http://localhost:11434/v1', {})).not.toThrow();
    expect(isLoopback('[::1]')).toBe(true);
    expect(isLoopback('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopback(new URL('http://[::ffff:127.0.0.1]:8000').hostname)).toBe(true);
    expect(isLoopback('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isLoopback('0:0:0:0:0:0:0:2')).toBe(false);
    expect(isLoopback('::ffff:7f00:1')).toBe(true);
    expect(isLoopback('::ffff:808:808')).toBe(false);
    expect(isLoopback('0:0:0:0:0:ffff:7f00:1')).toBe(true);
    expect(isLoopback('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
    expect(isLoopback('0:0:0:0:0:ffff:808:808')).toBe(false);
    expect(isLoopback('0::1')).toBe(true);
    expect(isLoopback('::0:1')).toBe(true);
    expect(isLoopback('::ffff:7f00:0001')).toBe(true);
    expect(isLoopback('::2')).toBe(false);
    expect(isLoopback('::1%lo')).toBe(true);
    expect(isLoopback('::ffff:7f00:1%eth0')).toBe(true);
    expect(isLoopback('fe80::1%1')).toBe(false);
    expect(isLoopback('::FFFF:127.0.0.1')).toBe(true);
    expect(isLoopback('LOCALHOST.')).toBe(true);
    expect(isLoopback('127.999.0.1')).toBe(false);
    expect(isLoopback('example.com')).toBe(false);
  });
  it('registry rejects unknown vendors and missing models', () => {
    expect(() => getProvider('nope:x')).toThrow(ConfigError);
    expect(() => getProvider('anthropic')).toThrow(/needs a model/);
  });
});

describe('error classification', () => {
  it('detects blips, honours Retry-After up to the cap, and advises', () => {
    expect(blipDelay(new ProviderError('HTTP 503 from h: busy', { status: 503 }))).toBe(1);
    expect(blipDelay(new ProviderError('x', { status: 429, retryAfter: 3 }))).toBe(3);
    expect(blipDelay(new ProviderError('x', { status: 429, retryAfter: 99 }))).toBe(5);
    expect(blipDelay(new ProviderError('HTTP 502 from h: bad'))).toBe(1);
    expect(blipDelay(new ProviderError('HTTP 401 from h: no', { status: 401 }))).toBeNull();
    expect(blipDelay(new TypeError('fetch failed'))).toBe(1);
    expect(nextStep(new ProviderError('x', { status: 401 }))).toMatch(/Re-enter the key/);
    expect(nextStep(new ProviderError('x', { status: 429 }))).toMatch(/Wait a minute/);
    expect(nextStep(new Error('plain'))).toBeNull();
    expect(parseRetryAfter('2')).toBe(2);
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull();
    expect(unreadableReply(new ProviderError('XML syntax error on line 3'))).toBe(true);
    expect(unreadableReply(new ProviderError('other'))).toBe(false);
  });
  it('scrubs keys from error text', () => {
    const t = safeErrorText(JSON.stringify({ error: { message: 'bad key ' + ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123'].join('-'), code: 'invalid_api_key' } }));
    expect(t).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
    expect(t).toContain('invalid_api_key');
  });
});

describe('anthropic over a real HTTP server', () => {
  it('streams text, sends images before text, records usage', async () => {
    let seen: { headers: http.IncomingHttpHeaders; body: any } | null = null;
    const base = await serve((req, body, res) => {
      seen = { headers: req.headers, body: JSON.parse(body) };
      sse(res, [
        { type: 'message_start', message: { usage: { input_tokens: 11 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'click 10 ' } },
        { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'x' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '20\n' } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ], true);
    });
    const p = getProvider('claude:claude-sonnet-5-5', new Config({ env: { ANTHROPIC_API_KEY: 'test-key' }, baseUrls: { anthropic: base } }));
    expect(p.name).toBe('anthropic:claude-sonnet-5-5');
    const text = await collect(p.stream([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }], { images: [frame], maxTokens: 50 }));
    expect(text).toBe('click 10 20\n');
    expect(seen!.headers['x-api-key']).toBe('test-key');
    expect(seen!.headers['anthropic-version']).toBe('2023-06-01');
    expect(seen!.body.system).toBe('S');
    expect(seen!.body.max_tokens).toBe(50);
    expect(seen!.body.messages[0].content.map((b: any) => b.type)).toEqual(['image', 'text']);
    expect(p.timing.inputTokens).toBe(11);
    expect(p.timing.outputTokens).toBe(5);
    expect(p.timing.truncated).toBe(true);
    expect(p.timing.doneAt).not.toBeNull();
  });
  it('maps HTTP errors with status, retry-after and redaction; requires a key', async () => {
    const base = await serve((_r, _b, res) => {
      res.writeHead(429, { 'retry-after': '2', 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: 'slow down' } }));
    });
    const p = getProvider('anthropic:m', new Config({ env: { ANTHROPIC_API_KEY: 'k' }, baseUrls: { anthropic: base } }));
    const err = await collect(p.stream([{ role: 'user', content: 'x' }])).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(429);
    expect(err.retryAfter).toBe(2);
    expect(err.message).toContain('slow down');
    expect(blipDelay(err)).toBe(2);
    const nokey = getProvider('anthropic:m', new Config({ env: {}, baseUrls: { anthropic: base } }));
    await expect(collect(nokey.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/no Anthropic API key/);
  });
  it('fails when the stream ends before message_stop', async () => {
    const base = await serve((_r, _b, res) => sse(res, [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } }]));
    const p = getProvider('anthropic:m', new Config({ env: { ANTHROPIC_API_KEY: 'k' }, baseUrls: { anthropic: base } }));
    await expect(collect(p.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/before message_stop/);
  });
});

describe('openai-compatible over a real HTTP server', () => {
  it('streams chat completions, sends images and Ollama think-off', async () => {
    let body: any; let auth: string | undefined;
    const base = await serve((req, b, res) => {
      body = JSON.parse(b); auth = req.headers.authorization;
      sse(res, [
        { choices: [{ delta: { content: 'wait ' } }] },
        { choices: [{ delta: { content: '500\n' }, finish_reason: 'length' }] },
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
        '[DONE]',
      ]);
    });
    const cfg = new Config({ env: { OLLAMA_API_KEY: 'ok' }, baseUrls: { ollama: base } });
    const p = getProvider('ollama:qwen2.5vl:7b', cfg);
    expect(await collect(p.stream([{ role: 'user', content: 'go' }], { images: [frame] }))).toBe('wait 500\n');
    expect(auth).toBe('Bearer ok');
    expect(body.think).toBe(false);
    expect(body.reasoning_effort).toBe('none');
    expect(body.messages[0].content.map((x: any) => x.type)).toEqual(['image_url', 'text']);
    expect(body.messages[0].content[0].image_url.url.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(p.timing.truncated).toBe(true);
    expect(p.timing.inputTokens).toBe(7);
  });
  it('surfaces in-stream errors and 404 model hints', async () => {
    const e1 = await serve((_r, _b, res) => sse(res, [{ error: { message: 'boom' } }]));
    const p1 = getProvider('vllm:m', new Config({ env: {}, baseUrls: { vllm: e1 } }));
    await expect(collect(p1.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/vllm error: boom/);
    const e2 = await serve((_r, _b, res) => { res.writeHead(404); res.end('{"error":{"message":"model not found"}}'); });
    const p2 = getProvider('lmstudio:ghost', new Config({ env: {}, baseUrls: { lmstudio: e2 } }));
    await expect(collect(p2.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/lmstudio:ghost/);
  });
  it('rejects a server that sends no events', async () => {
    const base = await serve((_r, _b, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>'); });
    const p = getProvider('vllm:m', new Config({ env: {}, baseUrls: { vllm: base } }));
    await expect(collect(p.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/no stream events/);
  });
});

describe('openrouter and deepseek', () => {
  it('retries once with minimal reasoning when it is mandatory, then remembers', async () => {
    const bodies: any[] = [];
    const base = await serve((_r, b, res) => {
      const j = JSON.parse(b); bodies.push(j);
      if (j.reasoning?.enabled === false) { res.writeHead(400); res.end('{"error":{"message":"Reasoning is mandatory for this endpoint"}}'); return; }
      sse(res, [{ choices: [{ delta: { content: 'done "x"\n' } }] }, '[DONE]']);
    });
    const p = getProvider('openrouter:google/gemini-x', new Config({ env: { OPENROUTER_API_KEY: 'k' }, baseUrls: { openrouter: base } }));
    expect(await collect(p.stream([{ role: 'user', content: 'x' }], { maxTokens: 100 }))).toBe('done "x"\n');
    expect(bodies).toHaveLength(2);
    expect(bodies[1].max_tokens).toBe(100 + 2048);
    expect(bodies[1].reasoning).toEqual({ effort: 'low', exclude: true });
    await collect(p.stream([{ role: 'user', content: 'x' }]));
    expect(bodies).toHaveLength(3);
    expect(bodies[2].reasoning.effort).toBe('low');
  });
  it('requires keys; deepseek disables thinking and uses the 0-1000 grid', async () => {
    const none = getProvider('openrouter:m', new Config({ env: {} }));
    await expect(collect(none.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/OPENROUTER_API_KEY/);
    let body: any;
    const base = await serve((_r, b, res) => { body = JSON.parse(b); sse(res, [{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]']); });
    const p = getProvider('deepseek:deepseek-flash', new Config({ env: { DEEPSEEK_API_KEY: 'k' }, baseUrls: { deepseek: base } })) as any;
    await collect(p.stream([{ role: 'user', content: 'x' }]));
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(p.coordinateSpace).toBe('norm1000');
  });
});

describe('openai responses', () => {
  it('streams output text deltas and usage', async () => {
    let body: any;
    const base = await serve((_r, b, res) => {
      body = JSON.parse(b);
      sse(res, [
        { type: 'response.output_text.delta', delta: 'say ' },
        { type: 'response.output_text.delta', delta: '"hi"\n' },
        { type: 'response.completed', response: { usage: { input_tokens: 4, output_tokens: 2 } } },
      ]);
    });
    const p = getProvider('openai:gpt-6-luna', new Config({ env: { OPENAI_API_KEY: 'k' }, baseUrls: { openai: base } }));
    expect(await collect(p.stream([{ role: 'user', content: 'x' }], { images: [frame] }))).toBe('say "hi"\n');
    expect(body.store).toBe(false);
    expect(body.input[0].content.map((c: any) => c.type)).toEqual(['input_text', 'input_image']);
    expect(p.timing.outputTokens).toBe(2);
  });
  it('raises on failed responses', async () => {
    const base = await serve((_r, _b, res) => sse(res, [{ type: 'response.failed', response: { error: { message: 'nope', code: 'server_error' } } }]));
    const p = getProvider('openai:m', new Config({ env: { OPENAI_API_KEY: 'k' }, baseUrls: { openai: base } }));
    await expect(collect(p.stream([{ role: 'user', content: 'x' }]))).rejects.toThrow(/response.failed: nope/);
  });
});

describe('fake provider and unreliable transport', () => {
  it('is deterministic per seed and still reassembles through the Brain', async () => {
    const text = 'say "a"\nclick 10 20\ndone "ok"\n';
    expect(unreliable(text, 5, 3).map(String)).toEqual(unreliable(text, 5, 3).map(String));
    for (const seed of [1, 2, 3, 4, 5]) {
      const fake = new FakeProvider('x', { script: text, chunk: 5, unreliableSeed: seed, restartAfter: seed === 5 ? 3 : null });
      const sink = new DryRunSink();
      const res = await new Brain(plannerFromProvider(fake), sink, undefined, { mode: 'dry-run' }).run('t');
      expect(res.status, `seed ${seed}`).toBe('done');
      expect(sink.planned.filter((l) => l.startsWith('click'))).toHaveLength(1);
    }
  });
  it('plays the demo script and records calls', async () => {
    const p = getProvider('fake:demo');
    expect(await collect(p.stream([{ role: 'user', content: 'x' }]))).toContain('dry run finished');
    expect((p as any).calls).toHaveLength(1);
    expect(p.timing).toBeInstanceOf(StreamTiming);
  });
});

describe('provider to brain, end to end', () => {
  it('a real HTTP planner drives a dry-run brain to done', async () => {
    const base = await serve((_r, b, res) => {
      const j = JSON.parse(b);
      expect(j.system).toContain('operates a');
      expect(j.messages[0].content[0].text).toContain('Task: open the menu');
      sse(res, [
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'click 100 100\ndone "opened' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: ' menu"\n' } },
        { type: 'message_stop' },
      ]);
    });
    const prov = getProvider('anthropic:claude-sonnet-5-5', new Config({ env: { ANTHROPIC_API_KEY: 'k' }, baseUrls: { anthropic: base } }));
    const sink = new DryRunSink();
    const res = await new Brain(plannerFromProvider(prov, { platform: 'linux' }), sink, undefined, { mode: 'dry-run' }).run('open the menu');
    expect(res.status).toBe('done');
    expect(sink.planned).toContain('click 100 100');
    expect(res.summary).toContain('opened menu');
  });
});
