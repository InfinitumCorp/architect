import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { inspectRegion } from '../src/skydive/inspect.js';
import { encodeJpeg } from '../src/skydive/capture/jpeg.js';
import { makeFrame } from '../src/skydive/capture/types.js';

function frameOf(w: number, h: number, display = null as any) {
  const data = new Uint8Array(w * h * 3).fill(200);
  return makeFrame({ jpeg: encodeJpeg({ width: w, height: h, data }), width: w, height: h, t: 1, display });
}

describe('skydive inspect', () => {
  it('rejects a region outside the screenshot', async () => {
    const r = await inspectRegion({ x: 500, y: 500, w: 10, h: 10 }, frameOf(100, 80));
    expect(r.image).toBeNull();
    expect(r.feedback).toEqual(['inspect failed: region outside the screenshot']);
  });
  it('crops, upscales up to 4x and re-encodes a real JPEG', async () => {
    const r = await inspectRegion({ x: -5, y: 10, w: 65, h: 40 }, frameOf(100, 80));
    expect(r.image!.width).toBe(60 * 4);
    expect(r.image!.height).toBe(40 * 4);
    expect(r.image!.label).toBe('inspect (0, 10, 60, 50)');
    const meta = await sharp(Buffer.from(r.image!.jpeg)).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(240);
  });
  it('reports the AX chain at the region center, capped at 3', async () => {
    const display = { displayId: 1, x: 0, y: 0, widthPt: 100, heightPt: 80, scale: 1, isMain: true };
    const seen: number[][] = [];
    const ax = (gx: number, gy: number) => { seen.push([gx, gy]); return ['a', 'b', 'c', 'd'].map((l) => ({ label: () => l })); };
    const r = await inspectRegion({ x: 0, y: 0, w: 10, h: 10 }, frameOf(100, 80, display), { axChain: ax });
    expect(seen).toEqual([[5, 5]]);
    expect(r.feedback).toEqual(['AX at inspect (0, 0, 10, 10) center: a < b < c']);
  });
  it('survives an AX failure and a decoder failure', async () => {
    const display = { displayId: 1, x: 0, y: 0, widthPt: 100, heightPt: 80, scale: 1, isMain: true };
    const r = await inspectRegion({ x: 0, y: 0, w: 10, h: 10 }, frameOf(100, 80, display), { axChain: () => { throw new Error('x'); } });
    expect(r.image).not.toBeNull();
    expect(r.feedback).toEqual([]);
    const bad = await inspectRegion({ x: 0, y: 0, w: 10, h: 10 }, frameOf(100, 80), { decode: async () => { throw new Error('bad jpeg'); } });
    expect(bad.feedback).toEqual(['inspect failed: bad jpeg']);
  });
});
