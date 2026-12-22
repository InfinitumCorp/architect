import { describe, it, expect } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bringToFront, parsePid, parseBundleId, parseAppName, MacFrontApp, makeFrontApp, type FrontApp,
} from '../src/skydive/act/focus.js';
import { UserInputMonitor } from '../src/skydive/act/interrupt.js';
import { KillSwitch } from '../src/skydive/killswitch.js';

const noSleep = async () => {};

class Scripted implements FrontApp {
  calls: string[] = [];
  constructor(private front: number[], private activates: boolean, private opens: boolean, private flipOn: 'activate' | 'open' | null) {}
  frontPid() { return this.front.length > 1 ? this.front.shift()! : this.front[0]; }
  activate() { this.calls.push('activate'); if (this.flipOn === 'activate') this.front = [7]; return this.activates; }
  openApp() { this.calls.push('open'); if (this.flipOn === 'open') this.front = [7]; return this.opens; }
  bundleId() { return null; }
  appName() { return null; }
}

describe('act/focus: parsing', () => {
  it('reads pid, bundle id and a sanitized name', () => {
    expect(parsePid('"pid"=123')).toBe(123);
    expect(parsePid('nothing')).toBeNull();
    expect(parseBundleId('"CFBundleIdentifier"="com.apple.Terminal"')).toBe('com.apple.Terminal');
    expect(parseBundleId('"CFBundleIdentifier"="-evil"')).toBeNull();
    expect(parseBundleId('"CFBundleIdentifier"=NULL')).toBeNull();
    expect(parseAppName('"LSDisplayName"="Fi\u0007nder"')).toBe('Finder');
    expect(parseAppName('"LSDisplayName"="' + 'x'.repeat(100) + '"')).toHaveLength(60);
    expect(parseAppName('"LSDisplayName"=""')).toBeNull();
  });
});

describe('act/focus: bringToFront', () => {
  it('returns already when the target is in front', async () => {
    const f = new Scripted([7], true, true, null);
    expect(await bringToFront(f, 7, 1, 0.05, noSleep)).toBe('already');
    expect(f.calls).toEqual([]);
  });
  it('activates and reads back', async () => {
    const f = new Scripted([3], true, true, 'activate');
    expect(await bringToFront(f, 7, 1, 0.05, noSleep)).toBe('activate');
  });
  it('falls back to open when activation is declined', async () => {
    const f = new Scripted([3], false, true, 'open');
    expect(await bringToFront(f, 7, 1, 0.05, noSleep)).toBe('open');
    expect(f.calls).toEqual(['activate', 'open']);
  });
  it('fails closed when the app never comes forward', async () => {
    const f = new Scripted([3], true, true, null);
    expect(await bringToFront(f, 7, 0.2, 0.05, noSleep)).toBeNull();
  });
});

describe('act/focus: MacFrontApp against a real fake lsappinfo executable', () => {
  it('reads front pid, bundle id, name and runs open -b', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-focus-'));
    const ls = join(dir, 'lsappinfo');
    writeFileSync(ls, `#!/bin/sh
case "$1" in
  front) echo "ASN:0x0-0x1";;
  info) case "$3" in
    pid) echo '"pid"=4242';;
    bundleid) echo '"CFBundleIdentifier"="com.example.App"';;
    name) echo '"LSDisplayName"="Example"';;
  esac;;
esac
`);
    const open = join(dir, 'open');
    writeFileSync(open, '#!/bin/sh\n[ "$1" = "-b" ] && [ "$2" = "com.example.App" ]\n');
    chmodSync(ls, 0o755); chmodSync(open, 0o755);
    const app = new MacFrontApp(ls, open);
    expect(app.frontPid()).toBe(4242);
    expect(app.bundleId(4242)).toBe('com.example.App');
    expect(app.appName(4242)).toBe('Example');
    expect(app.openApp(4242)).toBe(true);
    expect(new MacFrontApp(join(dir, 'missing'), open).frontPid()).toBeNull();
  });
  it('has no reader off macOS', () => {
    expect(makeFrontApp('linux')).toBeNull();
    expect(makeFrontApp('darwin')).toBeInstanceOf(MacFrontApp);
  });
});

describe('act/interrupt: UserInputMonitor', () => {
  it('ignores tagged events, records user input, kills on double Esc', () => {
    const ks = new KillSwitch();
    const seen: Array<[string, number | null, number]> = [];
    let killed = 0;
    const m = new UserInputMonitor(ks, (k, c, t) => seen.push([k, c, t]), () => { killed++; }, 'darwin', () => 10);
    m.handle('key_down', 0, true, 1);
    expect(m.userEvents).toBe(0);
    expect(m.idleFor()).toBe(Infinity);
    m.handle('mouse_down', null, false, 2);
    expect(m.userEvents).toBe(1);
    expect(m.idleFor()).toBe(8);
    m.handle('key_down', 53, false, 3);
    expect(killed).toBe(0);
    m.handle('key_down', 53, false, 3.2);
    expect(killed).toBe(1);
    expect(ks.stopped).toBe(true);
    expect(seen.map((s) => s[0])).toEqual(['mouse_down', 'key_down']);
  });
  it('uses the Windows Esc keycode on win32', () => {
    expect(new UserInputMonitor(new KillSwitch(), null, null, 'win32').escKeycode).toBe(0x1b);
  });
});
