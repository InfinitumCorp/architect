import { describe, it, expect } from 'vitest';
import { parseLine, isCommand } from '../src/skydive/commands.js';
import { ActionTiming } from '../src/skydive/clock.js';
import * as cons from '../src/skydive/console.js';
import * as r from '../src/skydive/loopRules.js';

const cmd = (line: string) => {
  const p = parseLine(line, {});
  if (!p || !isCommand(p)) throw new Error(`not a command: ${line} -> ${JSON.stringify(p)}`);
  return p;
};

describe('console widths', () => {
  it('counts CJK and emoji as two columns, combining marks as none', () => {
    expect(cons.displayWidth('abc')).toBe(3);
    expect(cons.displayWidth('日本')).toBe(4);
    expect(cons.displayWidth('é')).toBe(1);
    expect(cons.displayWidth('🙂')).toBe(2);
  });
  it('pads and truncates by columns', () => {
    expect(cons.pad('日本', 6)).toBe('日本  ');
    expect(cons.pad('ab', 5, '>')).toBe('   ab');
    expect(cons.pad('ab', 5, '^')).toBe(' ab  ');
    expect(cons.truncate('hello world', 8)).toBe('hello...');
    expect(cons.truncate('日本語日本語', 8)).toBe('日本...');
    expect(cons.truncate('short', 10)).toBe('short');
  });
});

describe('loop focus rules', () => {
  it('movesFocus', () => {
    expect(r.movesFocus(cmd('click 10 20'))).toBe(true);
    expect(r.movesFocus(cmd('type "hi"'))).toBe(true);
    expect(r.movesFocus(cmd('press cmd+n'))).toBe(true);
    expect(r.movesFocus(cmd('press shift'))).toBe(false);
    expect(r.movesFocus(cmd('hold shift'))).toBe(false);
    expect(r.movesFocus(cmd('hold a'))).toBe(true);
    expect(r.movesFocus(cmd('release all'))).toBe(true);
    expect(r.movesFocus(cmd('move 5 5'))).toBe(false);
  });
  it('keepsApp', () => {
    const field = { role: 'AXTextField' };
    expect(r.keepsApp(cmd('type "x"'), null, null, new Set())).toBe(true);
    expect(r.keepsApp(cmd('type "x"'), null, null, new Set(['cmd']))).toBe(false);
    expect(r.keepsApp(cmd('move 5 5'), null, null, new Set())).toBe(false);
    expect(r.keepsApp(cmd('move 5 5'), { role: 'AXButton' }, null, new Set())).toBe(true);
    expect(r.keepsApp(cmd('click 5 5'), field, null, new Set(), true)).toBe(true);
    expect(r.keepsApp(cmd('click 5 5'), field, null, new Set(), false)).toBe(false);
    expect(r.keepsApp(cmd('press return'), null, field, new Set())).toBe(true);
    expect(r.keepsApp(cmd('press cmd+a'), null, field, new Set())).toBe(false);
    expect(r.keepsApp(cmd('open "Notes"'), null, null, new Set())).toBe(false);
  });
  it('sendsKeys', () => {
    expect(r.sendsKeys(cmd('type "x"'))).toBe(true);
    expect(r.sendsKeys(cmd('press return'))).toBe(true);
    expect(r.sendsKeys(cmd('hold a'))).toBe(true);
    expect(r.sendsKeys(cmd('hold mouse left'))).toBe(false);
    expect(r.sendsKeys(cmd('release a'))).toBe(false);
    expect(r.sendsKeys(cmd('click 1 1'))).toBe(false);
  });
});

describe('system shortcuts', () => {
  it('normalises chords', () => {
    expect([...r.chordKeys(['rightcmd', 'fn', 'tab'])].sort()).toEqual(['cmd', 'tab']);
    expect([...r.chordKeys(['right'])]).toEqual(['right']);
  });
  it('flags global shortcuts per platform', () => {
    expect(r.globalShortcut(cmd('press cmd+space'), 'macos')).toBe(true);
    expect(r.globalShortcut(cmd('press cmd+space'), 'windows')).toBe(false);
    expect(r.globalShortcut(cmd('press cmd'), 'windows')).toBe(true);
    expect(r.globalShortcut(cmd('press alt+tab'), 'linux')).toBe(true);
    expect(r.globalShortcut(cmd('press cmd+c'), 'macos')).toBe(false);
    expect(r.globalShortcut(cmd('click 1 1'), 'macos')).toBe(false);
    expect(() => r.globalShortcut(cmd('press cmd+space'), 'beos')).toThrow(/unknown platform/);
  });
  it('Private Drive also refuses macOS screenshot chords', () => {
    expect(r.privateDriveShortcut(cmd('press cmd+shift+4'), 'macos')).toBe(true);
    expect(r.privateDriveShortcut(cmd('press cmd+shift+control+3'), 'macos')).toBe(true);
    expect(r.privateDriveShortcut(cmd('press cmd+shift+4'), 'windows')).toBe(false);
    expect(r.privateDriveShortcut(cmd('press control+cmd+q'), 'macos')).toBe(true);
  });
  it('sameApp is loose', () => {
    expect(r.sameApp('Chrome', 'Google Chrome')).toBe(true);
    expect(r.sameApp('Notes.app', 'notes')).toBe(true);
    expect(r.sameApp('~/Documents', 'Finder')).toBe(true);
    expect(r.sameApp('Notes', 'Slack')).toBe(false);
    expect(r.sameApp('', 'Slack')).toBe(false);
  });
  it('lists the apps never typed into', () => {
    expect(r.ADOPT_NEVER.has('com.apple.securityagent')).toBe(true);
    expect(r.DEICTIC.test('click this one')).toBe(true);
    expect(r.DEICTIC.test('click Save')).toBe(false);
  });
});

describe('timingTable', () => {
  it('aligns columns and shows - for missing marks', () => {
    const t = new ActionTiming({ turn: 1, index: 2, command: '日本語'.repeat(20), frameT: 0, requestT: 0.01, headersT: 0.05, lineStartT: 0.1, lineDoneT: 0.12, dispatchedT: 0.13 });
    const u = new ActionTiming({ turn: 1, index: 3, command: 'click 1 2', frameT: 0, requestT: 0.01 });
    const out = r.timingTable([t, u]).split('\n');
    expect(out).toHaveLength(4);
    expect(out[0]).toContain('command');
    expect(out[1]).toMatch(/^-+$/);
    expect(out[2].startsWith('  1.2')).toBe(false);
    expect(out[2]).toMatch(/^1\.2 {3}/);
    expect(out[2]).toContain('...');
    expect(cons.displayWidth(out[2])).toBe(cons.displayWidth(out[0]));
    expect(out[3]).toMatch(/^1\.3 +click 1 2/);
    expect(out[3]).toContain('-');
  });
});
