import { describe, it, expect } from 'vitest';
import {
  parseTable, ElementStore, MAX_ELEMENTS, cleanText, privacy,
} from '../src/skydive/index.js';

const payload = (over: Record<string, unknown> = {}) => ({
  table: 't1', frame_seq: 3, frame: [1000, 500],
  elements: [
    { n: 1, role: 'AXButton', x: 700, y: 120, w: 68, h: 48, title: 'Search', value: 'Search' },
    { n: 2, role: 'AXTextField', x: 10, y: 10, w: 100, h: 20, label: 'Name', value: 'Jev', layer: 'dialog' },
    { n: 3, role: 'AXButton', x: 5000, y: 5000, w: 10, h: 10, title: 'Offscreen' },
    { n: 4, role: 'AXButton', x: 0, y: 0, w: 10, h: 10, title: 'Off', enabled: false },
    { n: 5, role: 'AXButton', x: 0, y: 0, w: 0, h: 10, title: 'Empty' },
  ],
  ...over,
});

describe('skydive elements', () => {
  it('parses, drops offscreen/empty elements and renders prompt lines', () => {
    const t = parseTable(payload());
    expect([...t.elements.keys()]).toEqual([1, 2, 4]);
    expect(t.lines()).toEqual([
      '#1 button "Search" @734,144',
      '#2 textfield "Name" = "Jev" (in open dialog) @60,20',
      '#4 button "Off" (disabled) @5,5',
    ]);
    expect(t.lines('norm1000', 1)).toEqual(['#1 button "Search" @734,288']);
    expect(t.stateText()).toBe('button "Search"; textfield "Name" = "Jev"; button "Off"');
    expect(t.fits(1000, 500)).toBe(true);
    expect(t.fits(999, 500)).toBe(false);
  });
  it('cleans text: drops format chars, collapses spaces, caps', () => {
    expect(cleanText('Se​nd')).toBe('Send');
    expect(cleanText('a\u0007b   c\n d')).toBe('a b c d');
    expect(cleanText(5)).toBeNull();
    expect(cleanText('   ')).toBeNull();
    expect(cleanText('x'.repeat(500))!.length).toBe(200);
  });
  it('rejects malformed payloads', () => {
    expect(() => parseTable(payload({ table: '' }))).toThrow(/table id/);
    expect(() => parseTable(payload({ frame_seq: -1 }))).toThrow(/frame_seq/);
    expect(() => parseTable(payload({ frame: [0, 5] }))).toThrow(/frame size/);
    expect(() => parseTable(payload({ elements: new Array(301).fill({}) }))).toThrow(/oversized/);
    expect(() => parseTable(payload({ elements: [{ n: 1, role: 'AXButton', x: 1, y: 1, w: 1, h: 1 }, { n: 1, role: 'AXButton', x: 1, y: 1, w: 1, h: 1 }] }))).toThrow(/invalid element/);
    expect(() => parseTable(payload({ elements: [5] }))).toThrow(/invalid element/);
    expect(() => parseTable(payload({ elements: [{ n: 0, role: 'AXButton', x: 1, y: 1, w: 1, h: 1 }] }))).toThrow(/invalid element/);
  });
  it('caps at MAX_ELEMENTS and flags truncation', () => {
    const els = Array.from({ length: 200 }, (_, i) => ({ n: i + 1, role: 'AXButton', x: 1, y: 1, w: 10, h: 10 }));
    const t = parseTable(payload({ elements: els.slice(0, 200).slice(0, 300) }));
    expect(t.size).toBe(MAX_ELEMENTS);
    expect(t.truncated).toBe(true);
  });
  it('store handles unchanged updates and bounded waiting', async () => {
    const s = new ElementStore();
    expect(await s.waitFor(1, 1000, 500, 20)).toBeNull();
    s.receive(payload());
    expect(s.forFrame(1000, 500)?.frameSeq).toBe(3);
    expect(s.forFrame(1, 1)).toBeNull();
    s.receive({ unchanged: true, table: 't1', frame_seq: 9, frame: [1000, 500] });
    expect(s.latest!.frameSeq).toBe(9);
    s.receive({ unchanged: true, table: 'other', frame_seq: 20, frame: [1000, 500] });
    expect(s.latest!.frameSeq).toBe(9);
    const t0 = Date.now();
    const none = await s.waitFor(50, 1000, 500, 40);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(30);
    expect(none?.frameSeq).toBe(9);
    const pending = s.waitFor(12, 1000, 500, 2000);
    setTimeout(() => s.receive({ unchanged: true, table: 't1', frame_seq: 12, frame: [1000, 500] }), 10);
    expect((await pending)?.frameSeq).toBe(12);
    const prev = s.latest;
    const next = s.nextTable(prev);
    setTimeout(() => s.receive(payload({ table: 't2' })), 10);
    expect((await next).table).toBe('t2');
    s.clear();
    expect(s.latest).toBeNull();
  });
});

function frame(w: number, h: number, lit: Array<[number, number, number, number]>) {
  const data = new Uint8Array(w * h);
  for (const [x0, y0, x1, y1] of lit) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data[y * w + x] = 200;
  return { width: w, height: h, data };
}

describe('skydive privacy', () => {
  it('measures lit pixels outside a box and refuses leaks', () => {
    const f = frame(100, 100, [[10, 10, 40, 40]]);
    expect(privacy.litOutside(f, [0, 0, 50, 50])).toBe(0);
    expect(() => privacy.check(f, [0, 0, 50, 50])).not.toThrow();
    const leak = frame(100, 100, [[10, 10, 40, 40], [60, 60, 99, 99]]);
    expect(privacy.litOutside(leak, [0, 0, 50, 50])).toBeGreaterThan(0.02);
    expect(() => privacy.check(leak, [0, 0, 50, 50])).toThrow(/outside the target app/);
    expect(privacy.boxAround([[100, 100, 20, 20], [200, 150, 10, 10]])).toEqual([40, 20, 270, 240]);
    expect(() => privacy.litOutside({ width: 10, height: 10, data: new Uint8Array(5) }, [0, 0, 1, 1])).toThrow(/too small/);
  });
  it('FrameGuard passes isolated frames and trips on leaks, failing closed', () => {
    const rects = [[10, 10, 30, 30]];
    const g = new privacy.FrameGuard(rects, [100, 100]);
    expect(g.check(frame(100, 100, [[12, 12, 38, 38]]))).toBe(true);
    expect(g.passed).toBe(1);
    expect(g.check(frame(100, 100, [[12, 12, 38, 38], [70, 70, 90, 90]]))).toBe(false);
    expect(g.tripped).toMatch(/lit outside/);
    expect(g.check(frame(100, 100, []))).toBe(false);
    expect(g.blocked).toBe(2);
    expect(g.log[0]).toMatchObject({ w: 100, h: 100, passed: true });
  });
  it('FrameGuard holds unknown sizes, learns them and trips when held too long', () => {
    let clock = 0;
    const g = new privacy.FrameGuard([], [50, 50], 0.005, () => clock);
    // constructor with empty rects learns nothing
    expect(g.check(frame(80, 80, []))).toBe(false);
    expect(g.unknown).toEqual([80, 80]);
    expect(g.held).toBe(1);
    g.learn([80, 80], [[0, 0, 40, 40]]);
    expect(g.unknown).toBeNull();
    expect(g.check(frame(80, 80, [[1, 1, 30, 30]]))).toBe(true);
    const g2 = new privacy.FrameGuard([], null, 0.005, () => clock);
    g2.check(frame(10, 10, []));
    clock = 1000;
    expect(g2.heldTooLong()).toBe(false);
    clock = 2500;
    expect(g2.heldTooLong()).toBe(true);
    expect(g2.tripped).toMatch(/held/);
    const g3 = new privacy.FrameGuard([], null, 0.005, () => clock);
    clock = 0; g3.check(frame(10, 10, [])); clock = 3000; g3.check(frame(10, 10, []));
    expect(g3.tripped).toMatch(/unknown size 10x10/);
  });
});
