import { describe, expect, it } from 'vitest';
import { FrameRing } from '../src/skydive/capture/ring.js';
import { makeFrame } from '../src/skydive/capture/types.js';
import { Settler } from '../src/skydive/settle.js';

const fr = (t: number, changed: boolean) => makeFrame({ jpeg: new Uint8Array(1), width: 10, height: 10, t, changed });
const click = { verb: 'click', args: {}, asWritten: 'click 1 2' };

describe('skydive settle', () => {
  it('reports no change for a click when no frame changes', async () => {
    const ring = new FrameRing(8);
    ring.push(fr(1, true));
    const s = new Settler(ring, { appResponseTimeoutS: 0.05 });
    s.markDispatch(2, click);
    expect(await s.settle()).toBe(true);
    expect(s.feedback[0]).toContain('No visible screen change after click 1 2');
    expect(await s.settle()).toBe(false);
  });
  it('reports a change when a changed frame arrives', async () => {
    const ring = new FrameRing(8);
    ring.push(fr(1, true));
    const s = new Settler(ring, { appResponseTimeoutS: 1 });
    s.markDispatch(2, click);
    setTimeout(() => ring.push(fr(3, true)), 20);
    expect(await s.settle()).toBe(false);
    expect(s.feedback).toEqual([]);
  });
  it('advises on Return with no change', async () => {
    const ring = new FrameRing(8);
    const s = new Settler(ring, { appResponseTimeoutS: 0.05 });
    s.markDispatch(2, { verb: 'press', args: { keys: ['return'] }, asWritten: 'press return' });
    expect(await s.settle()).toBe(true);
    expect(s.feedback[0]).toContain('Return may not submit');
  });
  it('dry run never settles', async () => {
    const s = new Settler(new FrameRing(8), { dryRun: true, appResponseTimeoutS: 0.05 });
    s.markDispatch(2, click);
    expect(await s.settle()).toBe(false);
  });
  it('screenMoved: null, false, true', async () => {
    const ring = new FrameRing(8);
    const s = new Settler(ring, { appResponseTimeoutS: 0.05 });
    expect(await s.screenMoved()).toBeNull();
    s.markDispatch(2, null);
    expect(await s.screenMoved()).toBeNull();
    ring.push(fr(1, false));
    expect(await s.screenMoved()).toBe(false);
    ring.push(fr(5, true));
    expect(await s.screenMoved()).toBe(true);
  });
});
