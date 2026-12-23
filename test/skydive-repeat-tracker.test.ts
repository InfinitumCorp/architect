import { describe, expect, it } from 'vitest';
import { RepeatTracker } from '../src/skydive/frameChange.js';

function turn(t: RepeatTracker, acts: string[], c0: number | null, c1: number, fb: string[]) {
  t.startTurn();
  let blocked = 0;
  for (const a of acts) if (t.repeats(a)) blocked++;
  t.repeatBlocked = blocked;
  return t.afterRepeat(c0, c1, fb);
}

describe('RepeatTracker.afterRepeat', () => {
  it('warns on first repeat, blocks the third copy and reports stuck', () => {
    const t = new RepeatTracker();
    const fb: string[] = [];
    expect(turn(t, ['click 1'], 0, 0, fb)).toBe(false);
    expect(fb).toEqual([]);
    expect(turn(t, ['click 1'], 0, 0, fb)).toBe(false);
    expect(fb[0]).toContain('exactly the same actions');
    expect(turn(t, ['click 1'], 0, 0, fb)).toBe(true);
    expect(t.repeatStreak).toBe(2);
  });
  it('does not count repeats when the screen changed', () => {
    const t = new RepeatTracker();
    const fb: string[] = [];
    turn(t, ['scroll down'], 0, 1, fb);
    turn(t, ['scroll down'], 1, 2, fb);
    expect(t.repeatStreak).toBe(0);
    expect(fb).toEqual([]);
  });
  it('ignores turns without actions', () => {
    const t = new RepeatTracker();
    expect(turn(t, [], 0, 0, [])).toBe(false);
  });
});
