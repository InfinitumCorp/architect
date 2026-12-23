import { describe, expect, it } from 'vitest';
import { FrameRing } from '../src/skydive/capture/ring.js';
import { makeFrame } from '../src/skydive/capture/types.js';
import { FakeDecider } from '../src/skydive/decide/fake.js';
import { AxElementTable, ElementStore } from '../src/skydive/elements.js';
import { Verifier } from '../src/skydive/verifier.js';
import { ReplanWatcher } from '../src/skydive/replanWatch.js';

const fr = (t: number, meta: Record<string, unknown> = {}) =>
  makeFrame({ jpeg: new Uint8Array(1), width: 100, height: 100, t, changed: true, meta });

function setup(p: number) {
  const ring = new FrameRing(8);
  ring.push(fr(1));
  const d = new FakeDecider({ needs_replan: p });
  const v = new Verifier(ring, { dryRun: false, background: false, doneThreshold: 0.5 }, d);
  const reasons: string[] = [];
  const w = new ReplanWatcher({ ring, decide: (q, t, i) => v.decide(q, t, i), interrupt: (r) => reasons.push(r), pollMs: 5 });
  w.task = 'write note';
  return { ring, d, w, reasons };
}

describe('skydive replan watcher', () => {
  it('interrupts and records feedback on a large unexpected change', async () => {
    const { ring, d, w, reasons } = setup(0.9);
    const run = w.run(1);
    ring.push(fr(2, { changed_rect: [0, 0, 80, 80] }));
    expect(await run).toBe(true);
    expect(reasons).toEqual(['needs_replan']);
    expect(w.feedback[0]).toContain('re-plan');
    expect(d.calls[0].text).toContain('Plan so far: write note');
  });
  it('ignores small changes and changes right after our own dispatch', async () => {
    const { ring, d, w } = setup(0.9);
    w.lastDispatchT = 2;
    const ac = new AbortController();
    const run = w.run(1, ac.signal);
    ring.push(fr(2.5, { changed_rect: [0, 0, 80, 80] }));
    await new Promise((r) => setTimeout(r, 40));
    ring.push(fr(4, { changed_rect: [0, 0, 2, 2] }));
    await new Promise((r) => setTimeout(r, 40));
    ac.abort();
    expect(await run).toBe(false);
    expect(d.calls.length).toBe(0);
  });
  it('does not interrupt when the model says the plan holds', async () => {
    const { ring, d, w, reasons } = setup(0.2);
    const ac = new AbortController();
    const run = w.run(1, ac.signal);
    ring.push(fr(3, { changed_rect: [0, 0, 90, 90] }));
    await new Promise((r) => setTimeout(r, 60));
    ac.abort();
    expect(await run).toBe(false);
    expect(d.calls.length).toBe(1);
    expect(reasons).toEqual([]);
  });
  it('sameElements is false without a planned table', async () => {
    const { ring, w } = setup(0.1);
    expect(await w.sameElements(fr(2), ring.newest())).toBe(false);
  });
  it('sameElements compares real table contents, not identity', async () => {
    const { ring, w } = setup(0.1);
    const store = new ElementStore();
    const mk = (title: string, name: string) =>
      new AxElementTable(name, 2, 100, 100, new Map([[1, { x: 0, y: 0, w: 10, h: 10, role: 'button', title } as never]]));
    w.table = mk('Save', 'a');
    store.put(mk('Save', 'b'));
    const w2 = new ReplanWatcher({ ...w.deps, elements: store });
    w2.table = w.table;
    const base = ring.newest();
    expect(await w2.sameElements(fr(2), base)).toBe(true);
    store.put(mk('Cancel', 'c'));
    expect(await w2.sameElements(fr(2), base)).toBe(false);
  });
});
