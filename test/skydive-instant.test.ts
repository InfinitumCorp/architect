import { describe, it, expect } from 'vitest';
import { instant, parseLine, isCommand, TLDS } from '../src/skydive/index.js';
import { instantLink } from '../src/skydive/openLinks.js';

const { match, plan, isBrowser, InstantError, pointerInFrame } = instant;

describe('instantLink + TLDs', () => {
  it('turns real hosts into https links and leaves names alone', () => {
    expect(TLDS.size).toBeGreaterThan(1000);
    expect(instantLink('example.com')).toBe('https://example.com');
    expect(instantLink('example.org:8443/x')).toBe('https://example.org:8443/x');
    expect(instantLink('budget.csv')).toBeNull();
    expect(instantLink('Notes.app')).toBeNull();
    expect(instantLink('com.apple.Safari')).toBeNull();
    expect(instantLink('mailto:a@b.co')).toBe('mailto:a@b.co');
    expect(instantLink('ftp://x')).toBe('ftp://x');
  });
  it('does not guess https for non-numeric ports, bogus TLDs and hyphen-edged labels', () => {
    // Parses as an (invalid) scheme, so it passes through for linkError to refuse rather than becoming https.
    expect(instantLink('example.com:80a')).toBe('example.com:80a');
    expect(instantLink('example.com:')).toBe('https://example.com:');
    expect(instantLink('example.notatld')).toBeNull();
    expect(instantLink('-bad.example.com')).toBeNull();
    expect(instantLink('example.com/path?q=1#h')).toBe('https://example.com/path?q=1#h');
    expect(instantLink('EXAMPLE.COM')).toBe('https://EXAMPLE.COM');
  });
});

describe('instant match', () => {
  const p = 'macos';
  it('opens apps, folders and links', () => {
    expect(match('open Safari')?.text).toBe('Safari');
    expect(match('please open the Downloads folder')?.text).toBe('Downloads');
    expect(match('Open Amazon.com.')?.text).toBe('https://Amazon.com');
    expect(match('open the settings and turn on dark mode')).toBeNull();
    expect(match('open it')).toBeNull();
  });
  it('scrolls by notches and pages', () => {
    expect(match('scroll down')?.dy).toBe(360);
    expect(match('scroll up 2')?.dy).toBe(-240);
    expect(match('scroll down a lot')?.dy).toBe(960);
    expect(match('scroll down 31')).toBeNull();
    expect(match('scroll down half a page')?.pages).toBe(0.5);
    expect(match('scroll up 2 pages')?.pages).toBe(-2);
    expect(match('page down')?.pages).toBe(1);
  });
  it('repeats a recent scroll only inside the window', () => {
    expect(match('again', { lastScroll: [100, 0, 360], now: 110 })).toMatchObject({ kind: 'repeat', dy: 360, scale: 1 });
    expect(match('a little more', { lastScroll: [100, 0, 360], now: 110 })?.scale).toBe(0.5);
    expect(match('again', { lastScroll: [100, 0, 360], now: 120 })).toBeNull();
    expect(match('another page')?.pages).toBe(1);
    expect(match('another')).toBeNull();
  });
  it('maps shortcuts per platform and gates browser-only ones', () => {
    expect(match('undo', { platform: p })?.keys).toEqual(['cmd', 'z']);
    expect(match('undo', { platform: 'windows' })?.keys).toEqual(['control', 'z']);
    expect(match('reload')).toBeNull();
    expect(match('reload', { app: 'Google Chrome Canary', platform: p })?.keys).toEqual(['cmd', 'r']);
    expect(match('go back', { app: 'Safari', platform: 'linux' })?.keys).toEqual(['alt', 'left']);
    expect(match('recargar la página', { app: 'firefox', platform: p })?.keys).toEqual(['cmd', 'r']);
    expect(match('zoom in', { platform: 'linux' })?.keys).toEqual(['control', '=']);
    expect(match('next tab')?.keys).toEqual(['control', 'tab']);
    expect(match('previous tab')?.keys).toEqual(['control', 'shift', 'tab']);
    expect(isBrowser('Chrome.exe')).toBe(true);
    expect(isBrowser('Xcode')).toBe(false);
  });
  it('presses chords, clicks and types literal text only', () => {
    expect(match('press cmd+shift+t')?.keys).toEqual(['cmd', 'shift', 't']);
    expect(match('press\tcmd+t')?.keys).toEqual(['cmd', 't']);
    expect(match('press banana+x')).toBeNull();
    expect(match('double click')?.count).toBe(2);
    expect(match('right click')?.button).toBe('right');
    expect(match('type hello')?.text).toBe('hello');
    expect(match('type a reply to Anna')).toBeNull();
    expect(match('type "a reply to Anna"')?.text).toBe('a reply to Anna');
    expect(match('type "undo"')?.kind).toBe('type');
    expect(match('line one\nline two')).toBeNull();
  });
});

describe('instant plan', () => {
  it('produces command lines the real parser accepts', () => {
    const lines = [
      ...plan(match('scroll down')!, 1000, 800, [100, 200]),
      ...plan(match('press cmd+t')!, 1000, 800),
      ...plan(match('type "hi there"')!, 1000, 800),
      ...plan(match('open Safari')!, 1000, 800),
      ...plan(match('right click')!, 1000, 800, [10, 20]),
      ...plan(match('double click')!, 1000, 800, [10, 20]),
    ];
    expect(lines[0]).toBe('scroll 100 200 0 360');
    expect(lines[4]).toBe('click 10 20 right');
    for (const l of lines) expect(isCommand(parseLine(l))).toBe(true);
  });
  it('centres scrolls without a pointer and sizes pages by frame height', () => {
    expect(plan(match('page down')!, 1000, 800)).toEqual(['scroll 500 400 0 680']);
    expect(plan(match('scroll up')!, 1000, 800, [5000, 5])).toEqual(['scroll 500 400 0 -360']);
  });
  it('scales repeats with a 40px floor', () => {
    expect(plan({ ...match('again', { lastScroll: [0, 0, 120], now: 1 })!, scale: 0.5 }, 100, 100)).toEqual(['scroll 50 50 0 60']);
    expect(plan({ ...match('again', { lastScroll: [0, 0, 40], now: 1 })!, scale: 0.5 }, 100, 100)).toEqual(['scroll 50 50 0 40']);
  });
  it('raises user-facing errors', () => {
    expect(() => plan(match('click')!, 100, 100)).toThrow(InstantError);
    expect(() => plan(match('scroll down')!, 0, 0)).toThrow('no screen frame yet');
    expect(() => plan({ ...match('open Safari')!, text: 'ftp://x' }, 10, 10)).toThrow(/open_scheme_refused/);
  });
});

describe('pointerInFrame', () => {
  it('maps global points through a region or display', () => {
    const f = { width: 200, height: 100, meta: { region: [100, 50, 400, 200] } };
    expect(pointerInFrame(300, 150, f, {})).toEqual([100, 50]);
    expect(pointerInFrame(50, 150, f, {})).toBeNull();
    const g = { width: 100, height: 100, meta: { display: 'd1' } };
    const displays = { d1: { origin: [0, 0], width_pt: 50, height_pt: 50 } };
    expect(pointerInFrame(25, 10, g, displays)).toEqual([50, 20]);
    expect(pointerInFrame(NaN, 1, g, displays)).toBeNull();
    expect(pointerInFrame(1, 1, g, {})).toBeNull();
  });
});
