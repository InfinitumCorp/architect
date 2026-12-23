import { describe, expect, it } from 'vitest';
import { FrameRing } from '../src/skydive/capture/ring.js';
import { makeFrame } from '../src/skydive/capture/types.js';
import { FakeDecider } from '../src/skydive/decide/fake.js';
import type { Decider } from '../src/skydive/decide/base.js';
import { Verifier } from '../src/skydive/verifier.js';

const fr = (t: number) => makeFrame({ jpeg: new Uint8Array(1), width: 10, height: 10, t, changed: true });
const cfg = { dryRun: false, background: false, doneThreshold: 0.5 };
const mk = (d: Decider | null, over: Partial<typeof cfg> = {}, front: string | null = null) => {
  const ring = new FrameRing(8);
  ring.push(fr(1));
  const v = new Verifier(ring, { ...cfg, ...over }, d, null, async () => undefined, () => front);
  v.task = 'save the file';
  return { v, ring };
};

describe('skydive verifier', () => {
  it('verifyDone returns the step_done probability and passes the frame', async () => {
    const d = new FakeDecider({ step_done: 0.9 });
    const { v } = mk(d);
    expect(await v.verifyDone('file saved')).toBe(0.9);
    expect(d.calls[0].text).toContain('Expected effect: file saved');
    expect(d.calls[0].images).toBe(1);
  });
  it('returns null without a decider or frame', async () => {
    expect(await mk(null).v.verifyDone('x')).toBeNull();
    const v = new Verifier(new FrameRing(2), cfg, new FakeDecider(), null);
    expect(await v.earlyDone()).toBeNull();
  });
  it('text-only deciders get no images', async () => {
    const d = new FakeDecider({ step_done: 0.7 });
    (d as Decider).textOnly = true;
    const { v } = mk(d);
    await v.earlyDone();
    expect(d.calls[0].images).toBe(0);
    expect(d.calls[0].text).toContain('everything the task asks for is complete');
  });
  it('refuses done when the opened app is not in front', async () => {
    const d = new FakeDecider({ step_done: 0.99 });
    const { v } = mk(d, {}, 'Safari');
    v.opened = 'Notes';
    expect(await v.verifyDone('x')).toBe(0.0);
    expect(v.feedback[0]).toContain('"Notes" is not in front (the frontmost app is "Safari")');
    expect(d.calls).toHaveLength(0);
    expect(await v.earlyDone()).toBe(0.0);
  });
  it('app check is skipped in dry run, background and when front matches', () => {
    expect(mk(null, { dryRun: true }, 'Safari').v.appCheck()).toBeNull();
    const a = mk(null, { background: true }, 'Safari').v;
    a.opened = 'Notes';
    expect(a.appCheck()).toBeNull();
    const b = mk(null, {}, 'Google Chrome').v;
    b.opened = 'Chrome';
    expect(b.appCheck()).toBeNull();
  });
  it('a decider that throws yields null and logs decision_error', async () => {
    const bad: Decider = { name: 'bad', decide: async () => { throw new Error('boom'); } };
    const { v } = mk(bad);
    expect(await v.verifyDone('x')).toBeNull();
    expect(v.logs.some((l) => l.type === 'decision_error')).toBe(true);
  });
  it('verifyStep continues at or above threshold and wraps the step as untrusted', async () => {
    const d = new FakeDecider({ step_done: 0.5 });
    const { v } = mk(d);
    expect(await v.verifyStep('click 1 2', fr(1))).toBe(true);
    expect(d.calls[0].text).toContain('<<<UNTRUSTED PLAN STEP>>>\nclick 1 2\n<<<END UNTRUSTED PLAN STEP>>>');
    expect(v.checkedStepFailed).toBe(false);
  });
  it('verifyStep stops the plan below threshold with feedback', async () => {
    const { v } = mk(new FakeDecider({ step_done: 0.2 }));
    expect(await v.verifyStep('press return', fr(1))).toBe(false);
    expect(v.checkedStepFailed).toBe(true);
    expect(v.feedback[0]).toContain('verifier p=0.20 < 0.5');
    expect(v.feedback[0]).toContain('press return');
  });
  it('verifyStep fails closed with no decider', async () => {
    const { v } = mk(null);
    expect(await v.verifyStep('click 1 1', fr(1))).toBe(false);
    expect(v.feedback[0]).toContain('no verifier result');
  });
});
