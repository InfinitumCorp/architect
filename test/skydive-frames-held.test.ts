import { describe, expect, it } from 'vitest';
import { FrameRing } from '../src/skydive/capture/ring.js';
import { makeFrame } from '../src/skydive/capture/types.js';
import { framesHeldNow, waitFrames } from '../src/skydive/framesHeld.js';

const fr = (t: number) => makeFrame({ jpeg: new Uint8Array(1), width: 10, height: 10, t, changed: true });
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;

describe('skydive frames-held gate', () => {
  it('returns null at once when frames are healthy', async () => {
    const ring = new FrameRing(4);
    ring.push(fr(now()));
    expect(await waitFrames({ ring, now, framesHeldMaxS: 1, stopped: () => false })).toBeNull();
    expect(framesHeldNow({ ring })).toBe(false);
  });
  it('waits for the hold to clear, then for a newer frame', async () => {
    const ring = new FrameRing(4);
    ring.push(fr(now()));
    let held: [string, number] | null = ['sheet open', now()];
    const msgs: string[] = [];
    setTimeout(() => { held = null; ring.push(fr(now() + 0.01)); }, 60);
    const r = await waitFrames({ ring, now, framesHeldMaxS: 5, stopped: () => false, framesHeld: () => held, print: (m) => msgs.push(m), pollMs: 10 });
    expect(r).toBeNull();
    expect(msgs[0]).toContain('sheet open');
  });
  it('gives up with the reason at the deadline', async () => {
    const ring = new FrameRing(4);
    ring.push(fr(now()));
    const r = await waitFrames({ ring, now, framesHeldMaxS: 0.1, stopped: () => false, framesHeld: () => ['locked', now()], pollMs: 10 });
    expect(r).toBe('locked');
    expect(framesHeldNow({ ring, framesHeld: () => ['locked', 0] })).toBe(true);
  });
  it('gives up when stopped', async () => {
    const ring = new FrameRing(4);
    ring.push(fr(now()));
    expect(await waitFrames({ ring, now, framesHeldMaxS: 9, stopped: () => true, framesHeld: () => ['x', 0], pollMs: 10 })).toBe('x');
  });
});
