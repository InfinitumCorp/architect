/**
 * Scripted provider for tests and offline demos: streams canned text in small
 * chunks, like a real model. Ported from freefall providers/fake.py (MIT).
 * `unreliable()` replays a reply with repeated, reordered and late chunks (and
 * optionally restarted), seeded so a test sees the same order every run.
 */
import { Delta } from '../streamGuard.js';
import { Frame, Message, Provider, StreamOptions, StreamTiming } from './types.js';

export const DEFAULT_SCRIPT = 'open "Safari"\nwait 500\ndone "opened Safari (scripted)"\n';

export function demoScript(frame?: Frame): string {
  let x = 640, y = 360;
  if (frame && (x >= frame.width || y >= frame.height)) { x = Math.floor(frame.width / 2); y = Math.floor(frame.height / 2); }
  return 'say "This is a dry run. I plan every click and key, and post nothing."\n' +
    `move ${x} ${y}\nclick ${x} ${y}\ntype "hello from Freefall"\n` +
    'done "dry run finished, nothing was sent to your apps"\n';
}
export const DEMO_SCRIPT = demoScript();

/** mulberry32: small seeded PRNG (the Python original uses random.Random). */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function unreliable(text: string, chunk: number, seed: number, restartAfter: number | null = null): Delta[] {
  const rng = seededRng(seed);
  const parts: Delta[] = [];
  for (let i = 0; i < text.length; i += chunk) parts.push(new Delta(text.slice(i, i + chunk), i));
  let out: Delta[] = [];
  for (const p of parts) {
    out.push(p);
    if (rng() < 0.25) out.push(new Delta(p.text, p.offset, p.attempt));
  }
  for (let i = 0; i < out.length - 1; i += 3) {
    if (rng() < 0.5) [out[i], out[i + 1]] = [out[i + 1], out[i]];
  }
  if (parts.length > 2) {
    const early = parts[Math.floor(rng() * Math.floor(parts.length / 2))];
    out.splice(out.length - 1, 0, new Delta(early.text, early.offset, early.attempt));
  }
  if (restartAfter !== null) {
    const again = parts.map((p) => new Delta(p.text, p.offset, 1));
    out = [...out.slice(0, restartAfter), ...again];
  }
  return out;
}

export interface FakeOptions {
  script?: string | string[];
  chunk?: number;
  delayMs?: number;
  firstTokenMs?: number;
  unreliableSeed?: number | null;
  restartAfter?: number | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class FakeProvider implements Provider {
  supportsImages = true;
  supportsAudioIn = false;
  readonly model: string;
  readonly name: string;
  scripts: string[];
  chunk: number;
  timing = new StreamTiming();
  calls: { messages: Message[]; images: number }[] = [];
  constructor(model = '', private readonly opts: FakeOptions = {}) {
    this.model = model || 'scripted';
    this.name = `fake:${this.model}`;
    const s = opts.script;
    this.scripts = typeof s === 'string' ? [s] : s && s.length ? [...s] : [DEFAULT_SCRIPT];
    this.chunk = opts.chunk ?? 7;
  }

  async *stream(messages: Message[], o: StreamOptions = {}): AsyncGenerator<string | Delta> {
    this.timing = new StreamTiming();
    const images = o.images ?? [];
    this.calls.push({ messages, images: images.length });
    const idx = Math.min(this.calls.length - 1, this.scripts.length - 1);
    let text = this.scripts[idx];
    if (this.model === 'demo' && text === DEMO_SCRIPT && images.length) text = demoScript(images[images.length - 1]);
    if (this.opts.firstTokenMs) await sleep(this.opts.firstTokenMs);
    this.timing.markHeaders();
    let pieces: (string | Delta)[];
    if (this.opts.unreliableSeed !== undefined && this.opts.unreliableSeed !== null) {
      pieces = unreliable(text, this.chunk, this.opts.unreliableSeed + this.calls.length - 1, this.opts.restartAfter ?? null);
    } else {
      pieces = [];
      for (let i = 0; i < text.length; i += this.chunk) pieces.push(text.slice(i, i + this.chunk));
    }
    for (const piece of pieces) {
      if (this.opts.delayMs) await sleep(this.opts.delayMs);
      this.timing.markToken();
      yield piece;
    }
    this.timing.markDone();
  }
}
