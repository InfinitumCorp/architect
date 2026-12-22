import { describe, expect, it } from 'vitest';
import { TurnRules } from '../src/skydive/turnRules.js';
import type { Command } from '../src/skydive/commands.js';

const cmd = (verb: string, args: Record<string, any> = {}, raw = verb): Command => ({ verb, args, raw, index: 0 });

describe('TurnRules refusals', () => {
  it('guide mode refuses acting verbs and allows say/point', () => {
    const t = new TurnRules({ guide: true });
    expect(t.refuses(cmd('click', { x: 1, y: 1 }))).toBe(true);
    expect(t.refuses(cmd('say', { text: 'hi' }))).toBe(false);
    const n = t.refuse(cmd('click', {}, 'click 1 1'));
    expect(n.confirmed).toContain('guide mode never acts');
    expect(n.logType).toBe('guide_refused');
  });

  it('too-long type refuses and skips the rest of the turn, but a release still runs', () => {
    const t = new TurnRules({ maxTypeChars: 5 });
    const long = cmd('type', { text: 'abcdefgh' }, 'type "abcdefgh"');
    expect(t.refuses(long)).toBe(true);
    const n = t.refuse(long);
    expect(n.logType).toBe('type_too_long');
    expect(n.feedback).toContain('at most 5');
    expect(t.refuses(cmd('click'))).toBe(true);
    expect(t.refuse(cmd('click', {}, 'click 1 1')).confirmed).toMatch(/skipped: an earlier line/);
    expect(t.refuses(cmd('release', { key: 'shift' }))).toBe(false);
    expect(t.refuses(cmd('release', { key: 'mouse' }))).toBe(true);
    t.newTurn();
    expect(t.refuses(cmd('type', { text: 'abc' }))).toBe(false);
  });

  it('background mode refuses global shortcuts', () => {
    const t = new TurnRules({ background: true, platform: 'macos', appClient: true });
    const k = cmd('press', { keys: ['cmd', 'space'] }, 'press cmd space');
    expect(t.refuses(k)).toBe(true);
    expect(t.refuse(k).feedback).toContain('open "App Name"');
  });
});

describe('TurnRules stroke limits', () => {
  it('skips the 7th stroke once, with feedback only the first time', () => {
    const t = new TurnRules();
    for (let i = 0; i < 6; i++) expect(t.skipPastStrokeLimit(cmd('drag'))).toBeNull();
    const a = t.skipPastStrokeLimit(cmd('drag', {}, 'drag 1 1 2 2'))!;
    expect(a.feedback).toContain('at most 6 strokes');
    const b = t.skipPastStrokeLimit(cmd('click', {}, 'click 1 1'))!;
    expect(b.feedback).toBeUndefined();
    expect(b.confirmed).toContain('earlier line went past');
    expect(t.skipPastStrokeLimit(cmd('release', { key: 'mouse' }))).not.toBeNull();
    t.heldAt = [1, 1];
    expect(t.skipPastStrokeLimit(cmd('release', { key: 'mouse' }))).toBeNull();
  });

  it('caps move points while the mouse is held', () => {
    const t = new TurnRules();
    expect(t.skipPastStrokeLimit(cmd('hold', { key: 'mouse' }))).toBeNull();
    t.heldAt = [0, 0];
    for (let i = 0; i < 40; i++) expect(t.skipPastStrokeLimit(cmd('move'))).toBeNull();
    expect(t.skipPastStrokeLimit(cmd('move'))!.confirmed).toContain('40 move points');
  });
});
