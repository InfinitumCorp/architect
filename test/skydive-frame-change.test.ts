import { describe, expect, it } from 'vitest';
import { asked, ChangingAreas, PromptWindow, RepeatTracker, smallChange } from '../src/skydive/frameChange.js';

const fr = (meta: Record<string, unknown>, w = 1000, h = 1000) => ({ width: w, height: h, meta });

describe('PromptWindow', () => {
  it('treats keys before the prompt as takeover and keys in window as answers', () => {
    const p = new PromptWindow();
    p.askedT = 10;
    expect(p.answersPrompt(null, 9)).toBe(false);
    p.answering = true;
    expect(p.answersPrompt(null, 11)).toBe(true);
    p.answering = false;
    p.answeredT = 12;
    expect(p.answersPrompt(null, 11.5)).toBe(true);
    expect(p.answersPrompt(null, 12.05)).toBe(false);
    const ret = process.platform === 'win32' ? 0x0d : 36;
    expect(p.answersPrompt(ret, 12.05)).toBe(true);
    expect(p.answersPrompt(ret, 12.2)).toBe(false);
  });
});

describe('asked', () => {
  it('is true only for say-only turns', () => {
    expect(asked(new Set(['say']))).toBe(true);
    expect(asked(new Set(['say', 'note']))).toBe(true);
    expect(asked(new Set(['say', 'click']))).toBe(false);
    expect(asked(new Set(['note']))).toBe(false);
  });
});

describe('RepeatTracker', () => {
  it('flags a third identical turn', () => {
    const r = new RepeatTracker();
    r.prevActions = ['click 1 2', 'press return'];
    r.repeatStreak = 1;
    expect(r.repeats('click 1 2')).toBe(true);
    expect(r.repeats('press return')).toBe(true);
    const r2 = new RepeatTracker();
    r2.prevActions = ['click 1 2'];
    r2.repeatStreak = 1;
    expect(r2.repeats('click 3 4')).toBe(false);
    const r3 = new RepeatTracker();
    r3.prevActions = ['click 1 2'];
    expect(r3.repeats('click 1 2')).toBe(false);
  });
});

describe('ChangingAreas', () => {
  it('records new areas and recognizes nested ones', () => {
    const c = new ChangingAreas();
    expect(c.alreadyChanging(fr({}))).toBe(false);
    expect(c.alreadyChanging(fr({ changed_rect: [100, 100, 50, 50] }))).toBe(false);
    expect(c.alreadyChanging(fr({ changed_rect: [105, 105, 20, 20] }))).toBe(true);
    expect(c.alreadyChanging(fr({ changed_rect: [400, 400, 20, 20] }))).toBe(false);
    for (let i = 0; i < 30; i++) c.alreadyChanging(fr({ changed_rect: [i * 100, 900, 5, 5] }));
    expect(c.areas.length).toBe(16);
  });
});

describe('smallChange', () => {
  it('judges by area share, and never when windows or size differ', () => {
    expect(smallChange(fr({ changed_rect: [] }))).toBe(true);
    expect(smallChange(fr({ changed_rect: [0, 0, 10, 10] }))).toBe(true);
    expect(smallChange(fr({ changed_rect: [0, 0, 500, 500] }))).toBe(false);
    expect(smallChange(fr({}))).toBe(false);
    expect(smallChange(fr({ changed_rect: [1, 2, 3] }))).toBe(false);
    expect(smallChange(fr({ changed_rect: [], windows: 2 }), fr({ windows: 1 }))).toBe(false);
    expect(smallChange(fr({ changed_rect: [] }, 900), fr({}, 1000))).toBe(false);
  });
});
