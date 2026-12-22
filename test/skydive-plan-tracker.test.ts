import { describe, it, expect } from 'vitest';
import { parseLine, isCommand } from '../src/skydive/commands.js';
import { PlanTracker, leavesFieldAt, FOCUS_KEYS } from '../src/skydive/planTracker.js';

const cmd = (line: string) => {
  const p = parseLine(line, {});
  if (!p || !isCommand(p)) throw new Error(`not a command: ${line}`);
  return p;
};
const field = { role: 'AXTextField', title: 'Name', x: 0, y: 0, w: 100, h: 20 };
const button = { role: 'AXButton', title: 'Delete', x: 10, y: 5, w: 20, h: 10 };
const mk = () => {
  const t = new PlanTracker();
  t.table = { elements: new Map([[1, field], [2, button]]), table: 'T1' };
  return t;
};

describe('leavesFieldAt', () => {
  it('finds tab/escape but not line breaks', () => {
    expect(leavesFieldAt('abc')).toBe(-1);
    expect(leavesFieldAt('ab\tc')).toBe(2);
    expect(leavesFieldAt('a\nb')).toBe(-1);
    expect(leavesFieldAt('a\x1bb')).toBe(1);
    expect(FOCUS_KEYS.has('return')).toBe(true);
  });
});

describe('PlanTracker', () => {
  it('hit picks the smallest element under a point', () => {
    const t = mk();
    expect(t.hit(15, 8)).toBe(button);
    expect(t.hit(80, 15)).toBe(field);
    expect(t.hit(500, 500)).toBeNull();
  });
  it('click on a text field plans focus there; button clears it', () => {
    const t = mk();
    const r = t.plan(cmd('click 80 15'));
    expect(r.targets).toEqual([field]);
    expect(t.focus).toBe(field);
    expect(t.pointerAt).toEqual([80, 15]);
    t.plan(cmd('click 15 8'));
    expect(t.focus).toBeNull();
  });
  it('return after clicking a button targets that planned focus only when text role', () => {
    const t = mk();
    t.plan(cmd('click 80 15'));
    expect(t.plan(cmd('press return')).targets).toEqual([field]);
  });
  it('typing a tab drops planned focus; client focus counts only until stale', () => {
    const t = mk();
    t.clientFocus = () => button;
    expect(t.focused()).toEqual([button]);
    t.plan(cmd('click 80 15'));
    expect(t.clientStale).toBe(true);
    expect(t.focused()).toEqual([field]);
    t.plan(cmd('type "a\tb"'));
    expect(t.focus).toBeNull();
  });
  it('tracks held keys and mouse hold point', () => {
    const t = mk();
    t.plan(cmd('move 15 8'));
    const h = cmd('hold mouse');
    const r = t.plan(h);
    expect(t.plannedHeld.has('mouse')).toBe(true);
    expect(t.holdPoints.get(h)).toEqual([15, 8]);
    expect(r.held.has('mouse')).toBe(false);
    expect(t.plan(cmd('release mouse')).targets).toEqual([button]);
    expect(t.plannedHeld.has('mouse')).toBe(false);
  });
  it('snap rewrites point X Y onto the smallest element', () => {
    const t = mk();
    const s = t.snap(cmd('point 15 8'));
    expect(s.verb).toBe('el_point');
    expect(s.args.el).toBe(2);
    expect(s.raw).toBe('point #2');
    const miss = cmd('point 900 900');
    expect(t.snap(miss)).toBe(miss);
  });
});
