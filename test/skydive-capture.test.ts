import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { capture } from '../src/skydive/index.js';
import type { RasterImage } from '../src/skydive/capture/jpeg.js';

const {
  encodeJpeg, rgb, fromRgba, fitSize, resize, downscale, encodeJpegImage, thumbnail, diffScore,
  THUMB_WIDTH, THUMB_HEIGHT, ChangeGate, makeFrame, FrameRing, META_GRACE_S, showsAfter,
  Capturer, displayAt, pickDisplay,
} = capture;

function gradient(w: number, h: number): RasterImage {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      data[i] = Math.round((x / Math.max(1, w - 1)) * 255);
      data[i + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
      data[i + 2] = 128;
    }
  }
  return { width: w, height: h, data };
}

describe('jpeg encoder', () => {
  it('produces a real baseline JPEG that decodes back to the source colors', async () => {
    const jpg = encodeJpeg(rgb(200, 100, 50, 37, 21), { quality: 80 });
    expect(jpg[0]).toBe(0xff);
    expect(jpg[1]).toBe(0xd8);
    expect(jpg[jpg.length - 2]).toBe(0xff);
    expect(jpg[jpg.length - 1]).toBe(0xd9);
    const meta = await sharp(Buffer.from(jpg)).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(37);
    expect(meta.height).toBe(21);
    expect(meta.channels).toBe(3);
    const raw = await sharp(Buffer.from(jpg)).raw().toBuffer();
    expect(Math.abs(raw[0] - 200)).toBeLessThanOrEqual(4);
    expect(Math.abs(raw[1] - 100)).toBeLessThanOrEqual(4);
    expect(Math.abs(raw[2] - 50)).toBeLessThanOrEqual(4);
  });
  it('round-trips a gradient within JPEG error and encodes quality-dependent sizes', async () => {
    const img = gradient(64, 48);
    const jpg = encodeJpeg(img, { quality: 70 });
    const raw = await sharp(Buffer.from(jpg)).raw().toBuffer();
    let err = 0;
    for (let i = 0; i < img.data.length; i++) err += Math.abs(img.data[i] - raw[i]);
    expect(err / img.data.length).toBeLessThan(3);
    const low = encodeJpegImage(img, 10);
    const high = encodeJpegImage(img, 95);
    expect(low.length).toBeLessThan(high.length);
    // non-multiple-of-8 dimensions are padded, not clipped
    const odd = encodeJpeg(gradient(13, 9), { quality: 60 });
    const m = await sharp(Buffer.from(odd)).metadata();
    expect([m.width, m.height]).toEqual([13, 9]);
  });
  it('validates input', () => {
    expect(() => encodeJpeg({ width: 0, height: 1, data: new Uint8Array() })).toThrow(/positive image size/);
    expect(() => encodeJpeg({ width: 2, height: 2, data: new Uint8Array(3) })).toThrow(/RGB/);
    expect(fromRgba(new Uint8Array([1, 2, 3, 255, 4, 5, 6, 0]), 2, 1)).toEqual({ width: 2, height: 1, data: new Uint8Array([1, 2, 3, 4, 5, 6]) });
    expect(() => fromRgba(new Uint8Array(4), 2, 1)).toThrow(/RGBA/);
  });
});

describe('gate helpers', () => {
  it('fitSize caps the long edge, keeps aspect and never upscales', () => {
    expect(fitSize(1280, 720, 1280)).toEqual([1280, 720]);
    expect(fitSize(2560, 1440, 1280)).toEqual([1280, 720]);
    expect(fitSize(1000, 3000, 1280)).toEqual([427, 1280]);
    expect(fitSize(1, 10000, 10)).toEqual([1, 10]);
    expect(fitSize(5, 5, 2)).toEqual([2, 2]);
    expect(fitSize(3, 1, 2)).toEqual([2, 1]);
  });
  it('downscale resizes only when needed and keeps dimensions', () => {
    const img = gradient(40, 20);
    expect(downscale(img, 100)).toBe(img);
    const small = downscale(img, 20);
    expect([small.width, small.height]).toEqual([20, 10]);
    expect(small.data.length).toBe(20 * 10 * 3);
    // solid color stays solid through bilinear resize
    const solid = resize(rgb(10, 20, 30, 4, 4), 7, 5);
    expect(solid.data[0]).toBe(10);
    expect(solid.data[solid.data.length - 1]).toBe(30);
  });
  it('thumbnail is 96x60 gray luma', () => {
    const th = thumbnail(rgb(255, 255, 255, 10, 10));
    expect([th.width, th.height]).toEqual([THUMB_WIDTH, THUMB_HEIGHT]);
    expect(th.data[0]).toBe(255);
    expect(th.data[1]).toBe(255);
    expect(th.data[2]).toBe(255);
    const red = thumbnail(rgb(255, 0, 0, 4, 4));
    expect(red.data[0]).toBe(76); // round(0.299*255)
  });
  it('diffScore is 255 for a first frame and the mean abs gray difference otherwise', () => {
    const a = thumbnail(rgb(100, 100, 100, 8, 8));
    const b = thumbnail(rgb(100, 100, 100, 8, 8));
    const c = thumbnail(rgb(120, 120, 120, 8, 8));
    expect(diffScore(null, a)).toBe(255);
    expect(diffScore(a, b)).toBe(0);
    expect(diffScore(a, c)).toBeCloseTo(20, 0);
    expect(() => diffScore(a, { width: 2, height: 2, data: new Uint8Array(12) })).toThrow(/differ in size/);
  });
  it('ChangeGate keeps changed frames and heartbeats, drops unchanged ones', () => {
    const gate = new ChangeGate(1.5, 2.0);
    const a = rgb(100, 100, 100, 32, 20);
    const b = rgb(150, 150, 150, 32, 20);
    const r1 = gate.check(a, 0);
    expect(r1).toMatchObject({ keep: true, changed: true });
    expect(r1.score).toBe(255);
    // same image, before heartbeat: dropped
    const r2 = gate.check(a, 1);
    expect(r2).toMatchObject({ keep: false, changed: false, score: 0 });
    // heartbeat reached: kept but not changed
    const r3 = gate.check(a, 2.0);
    expect(r3.keep).toBe(true);
    expect(r3.changed).toBe(false);
    // changed image: kept and changed
    const r4 = gate.check(b, 2.1);
    expect(r4.keep).toBe(true);
    expect(r4.changed).toBe(true);
    expect(r4.score).toBeCloseTo(50, 0);
    expect(gate.lastKeptT).toBe(2.1);
  });
});

describe('FrameRing', () => {
  const frame = (t: number, changed = true, meta: Record<string, unknown> = {}) =>
    makeFrame({ jpeg: new Uint8Array([1]), width: 2, height: 2, t, changed, meta });

  it('pushes with increasing seq, bounds size, and tracks changes', () => {
    const ring = new FrameRing(3);
    for (let i = 1; i <= 5; i++) ring.push(frame(i, i % 2 === 0));
    expect(ring.seq).toBe(5);
    expect(ring.latest().map((f) => f.seq)).toEqual([5]);
    expect(ring.latest(10).map((f) => f.seq)).toEqual([3, 4, 5]);
    expect(ring.latest(0)).toEqual([]);
    expect(ring.newest()?.seq).toBe(5);
    expect(ring.changes).toBe(2);
    expect(ring.lastChangedT).toBe(4);
    const f = frame(9);
    ring.push(f, 42);
    expect(f.seq).toBe(42);
    expect(ring.seq).toBe(42);
  });
  it('changedAfter finds the first changed frame strictly after t', () => {
    const ring = new FrameRing();
    ring.push(frame(1, true));
    ring.push(frame(2, false));
    ring.push(frame(3, true));
    expect(ring.changedAfter(0)?.t).toBe(1);
    expect(ring.changedAfter(1)?.t).toBe(3);
    expect(ring.changedAfter(3)).toBeNull();
    expect(new FrameRing().newest()).toBeNull();
  });
  it('waitFor resolves on a later push, times out, and supports polling predicates', async () => {
    const ring = new FrameRing();
    const wait = ring.waitFor((f) => f.t > 5, 2);
    setTimeout(() => ring.push(frame(6)), 10);
    expect((await wait)?.t).toBe(6);
    expect(await ring.waitFor(() => false, 0.02)).toBeNull();
    const pending = frame(1, false, { ok: false });
    ring.push(pending);
    const polled = ring.waitFor((f) => f.meta.ok === true, 2, 0.01);
    setTimeout(() => { pending.meta.ok = true; }, 20);
    expect(await polled).toBe(pending);
    expect((await ring.waitFirst(1))?.t).toBe(6);
    ring.notify(); // no waiters: harmless
  });
  it('waitChangeAfter respects session time and client captured time', async () => {
    const ring = new FrameRing();
    const early = frame(1.0, true);
    const late = frame(2.0, true);
    ring.push(early);
    expect(showsAfter(early, 0.5, null)).toBe(true);
    expect(showsAfter(early, 1.0, null)).toBe(false);
    // client clock: captured before the input never counts, however late it arrives
    expect(showsAfter(frame(9, true, { captured: 4.9 }), 0, 5)).toBe(false);
    expect(showsAfter(frame(9, true, { captured: 5.1 }), 0, 5)).toBe(true);
    // a non-numeric captured value is ignored: arrival time decides
    expect(showsAfter(frame(9, true, { captured: true }), 0.5, 0.5)).toBe(true);
    const waiting = ring.waitChangeAfter(1.5, 2);
    setTimeout(() => ring.push(late), 10);
    expect(await waiting).toBe(late);
    // unchanged frames do not count
    ring.push(frame(3.0, false));
    expect(await ring.waitChangeAfter(2.5, 0.05)).toBeNull();
  });
  it('waitChangeAfter holds a frame without metadata for the grace period, then accepts it', async () => {
    expect(META_GRACE_S).toBe(0.05);
    const ring = new FrameRing();
    const noMeta = frame(1.0, true);
    ring.push(noMeta);
    const start = performance.now();
    const got = await ring.waitChangeAfter(0.5, 2, 0.5);
    expect(got).toBe(noMeta);
    expect(performance.now() - start).toBeGreaterThanOrEqual(40);
    // metadata arriving during the grace resolves immediately
    const ring2 = new FrameRing();
    const withMeta = frame(1.0, true);
    ring2.push(withMeta);
    const p = ring2.waitChangeAfter(0.5, 2, 0.5);
    setTimeout(() => { withMeta.meta.captured = 0.9; ring2.notify(); }, 5);
    expect(await p).toBe(withMeta);
  });
});

describe('Capturer', () => {
  const display = { displayId: 1, x: 0, y: 0, widthPt: 64, heightPt: 40, scale: 1, isMain: true };
  const clock = { now: () => 0 };

  it('captures once, encodes a frame, fills stats and meta, and records verified_t on drops', async () => {
    let n = 0;
    let now = 0;
    const backend = { name: 'fake', grab: () => { n++; return rgb(n * 50, 0, 0, 32, 20); } };
    const frames: unknown[] = [];
    const cap = new Capturer(backend, display, clock, { nowMs: () => (now += 1), onFrame: (f) => frames.push(f), gate: new ChangeGate(1.5, 100) });
    const f1 = await cap.captureOnce();
    expect(f1).not.toBeNull();
    expect(f1!.jpeg[0]).toBe(0xff);
    expect(f1!.width).toBe(32);
    expect(f1!.height).toBe(20);
    expect(f1!.changed).toBe(true);
    expect(f1!.diff).toBe(255);
    expect(f1!.display).toBe(display);
    expect(f1!.meta.backend).toBe('fake');
    expect(typeof f1!.meta.grab_ms).toBe('number');
    expect(cap.stats).toMatchObject({ grabs: 1, kept: 1, errors: 0 });
    expect(frames).toEqual([f1]);
    // second identical frame is dropped by the gate; newest gets verified_t
    backend.grab = () => rgb(n * 50, 0, 0, 32, 20);
    const f2 = await cap.captureOnce();
    expect(f2).toBeNull();
    expect(cap.stats.grabs).toBe(2);
    expect(cap.stats.kept).toBe(1);
    expect(cap.ring.newest()!.meta.verified_t).toBe(0);
  });
  it('runs a loop, stops, and reports capture loss only after a first frame', async () => {
    let grabs = 0;
    let fail = false;
    const backend = {
      name: 'fake',
      grab: () => {
        grabs++;
        if (fail) throw new Error('screen locked');
        return rgb(grabs * 40, 0, 0, 16, 16);
      },
    };
    const lost = { count: 0 };
    const cap = new Capturer(backend, display, { now: () => grabs * 0.1 }, { fps: 200, gate: new ChangeGate(0.5, 0), onCaptureLost: () => lost.count++ });
    cap.start();
    await new Promise((r) => setTimeout(r, 40));
    await cap.stop();
    const kept = cap.stats.kept;
    expect(kept).toBeGreaterThan(0);
    expect(lost.count).toBe(0);
    // a backend that fails after frames were kept triggers onCaptureLost and ends the loop
    fail = true;
    const cap2 = new Capturer(backend, display, clock, { fps: 200, gate: new ChangeGate(0.5, 0), onCaptureLost: () => lost.count++ });
    cap2.ring.push(makeFrame({ jpeg: new Uint8Array([1]), width: 1, height: 1, t: 0 }));
    cap2.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(lost.count).toBe(1);
    expect(cap2.stats.errors).toBeGreaterThan(0);
    expect(cap2.lastError).toBe('screen locked');
    await cap2.stop();
    // failure before any frame: errors counted, no capture-lost callback
    const cap3 = new Capturer({ name: 'bad', grab: () => { throw new Error('nope'); } }, display, clock, { fps: 200, onCaptureLost: () => lost.count++ });
    cap3.start();
    await new Promise((r) => setTimeout(r, 20));
    await cap3.stop();
    expect(cap3.stats.errors).toBeGreaterThan(0);
    expect(lost.count).toBe(1);
  });
});

describe('display selection', () => {
  const main = { displayId: 1, x: 0, y: 0, widthPt: 1440, heightPt: 900, scale: 2, isMain: true };
  const side = { displayId: 2, x: 1440, y: 0, widthPt: 1920, heightPt: 1080, scale: 1, isMain: false };
  it('displayAt uses half-open bounds', () => {
    expect(displayAt(0, 0, [main, side])).toBe(main);
    expect(displayAt(1439.9, 899.9, [main, side])).toBe(main);
    expect(displayAt(1440, 0, [main, side])).toBe(side);
    expect(displayAt(3360, 0, [main, side])).toBeNull();
    expect(displayAt(-1, 0, [main, side])).toBeNull();
  });
  it('pickDisplay picks under the cursor, clamps indexes, and fails on no displays', async () => {
    const source = { listDisplays: () => [main, side], cursorPosition: async (): Promise<[number, number]> => [1500, 10] };
    expect((await pickDisplay(0, source)).displayId).toBe(2);
    expect((await pickDisplay(1, source)).displayId).toBe(1);
    expect((await pickDisplay(2, source)).displayId).toBe(2);
    expect((await pickDisplay(99, source)).displayId).toBe(2);
    const off = { ...source, cursorPosition: async (): Promise<[number, number]> => [-5, -5] };
    expect((await pickDisplay(0, off)).displayId).toBe(1);
    await expect(pickDisplay(0, { listDisplays: () => [], cursorPosition: () => [0, 0] })).rejects.toThrow(/no active display/);
  });
});
