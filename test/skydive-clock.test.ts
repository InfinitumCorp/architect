import { describe, it, expect } from 'vitest';
import { platforms, clock } from '../src/skydive/index.js';

const { PLATFORMS, PLATFORM_NAMES, localPlatform, resolvePlatform } = platforms;
const { CLOCKS, SessionClock, ms, ActionTiming } = clock;

describe('platforms', () => {
  it('lists the three client OSes and their display names', () => {
    expect([...PLATFORMS]).toEqual(['macos', 'windows', 'linux']);
    expect(PLATFORM_NAMES).toEqual({ macos: 'macOS', windows: 'Windows', linux: 'Linux' });
  });
  it('resolves a named platform, defaults to the local one and rejects unknown names', () => {
    expect(resolvePlatform('linux')).toBe('linux');
    expect(resolvePlatform('windows')).toBe('windows');
    expect(resolvePlatform(null)).toBe(localPlatform());
    expect(resolvePlatform(undefined)).toBe(localPlatform());
    expect(['macos', 'windows']).toContain(localPlatform());
    expect(() => resolvePlatform('beos')).toThrow(/unknown platform/);
    expect(() => resolvePlatform('')).toThrow(/unknown platform/);
    expect(() => resolvePlatform('Linux')).toThrow(/unknown platform/);
  });
});

describe('clock', () => {
  it('exposes the six clock names in order', () => {
    expect([...CLOCKS]).toEqual(['observation', 'transport', 'inference', 'dispatch', 'app_response', 'feedback']);
  });
  it('ms rounds to 0.1 and is null when a mark is missing', () => {
    expect(ms(1.0, 1.12345)).toBe(123.5);
    expect(ms(0, 0.00001)).toBe(0);
    expect(ms(2, 1)).toBe(-1000);
    expect(ms(null, 1)).toBeNull();
    expect(ms(1, null)).toBeNull();
    expect(ms(undefined, undefined)).toBeNull();
  });
  it('SessionClock measures seconds from its start on an injected monotonic clock', () => {
    let mono = 100;
    let wall = 1_700_000_000;
    const c = new SessionClock(() => mono, () => wall);
    expect(c.now()).toBe(0);
    mono = 102.5;
    expect(c.now()).toBe(2.5);
    expect(c.fromMono(104)).toBe(4);
    expect(c.wall(3)).toBe(1_700_000_003);
    wall = 1_700_000_010;
    expect(c.wall(3)).toBe(1_700_000_003);
  });
  it('ActionTiming derives all clocks, falling back to request time for headers', () => {
    const t = new ActionTiming({
      turn: 1, index: 2, command: 'click 5 6',
      frameT: 10, requestT: 10.1, headersT: 10.4, lineStartT: 10.9, lineDoneT: 11.2,
      dispatchedT: 11.3, appResponseT: 11.8, feedbackT: 12.1,
    });
    expect(t.clocks()).toEqual({
      observation: 100, transport: 300, inference: 500, dispatch: 100,
      app_response: 500, feedback: 300, line: 300, total: 1300,
    });
    expect(t.format()).toBe('obs=100 net=300 inf=500 line=300 disp=100 app=500 fb=300 total=1300 ms');
    const noHeaders = new ActionTiming({ turn: 0, index: 0, command: 'move 1 1', frameT: 1, requestT: 1.2, lineStartT: 1.5 });
    expect(noHeaders.clocks().transport).toBeNull();
    expect(noHeaders.clocks().inference).toBe(300);
    expect(noHeaders.clocks().dispatch).toBeNull();
    expect(noHeaders.format()).toBe('obs=200 net=- inf=300 line=- disp=- app=- fb=- total=- ms');
  });
  it('ActionTiming toDict carries raw marks, extra and derived clocks', () => {
    const t = new ActionTiming({ turn: 3, index: 0, command: 'scroll 1 2 0 40', frameT: 0, requestT: 0.01, extra: { dry: true } });
    const d = t.toDict() as any;
    expect(d.turn).toBe(3);
    expect(d.command).toBe('scroll 1 2 0 40');
    expect(d.frame_t).toBe(0);
    expect(d.request_t).toBe(0.01);
    expect(d.extra).toEqual({ dry: true });
    expect(d.clocks.observation).toBe(10);
    expect(d.clocks.total).toBeNull();
    t.extra.added = 1;
    expect(t.toDict().extra).toEqual({ dry: true, added: 1 });
  });
});
