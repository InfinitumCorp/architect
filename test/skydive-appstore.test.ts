import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { appNotes, datadir, appStatus } from '../src/skydive/index.js';

const { AppNotes, AppNotesError, appKey, shownNameHint, FILE_NAME, MAX_APPS, MAX_LINES, MAX_CHARS } = appNotes;
const { human, privacy, writable, stores, report, LOG_NAME, TASKS_FILE, CATALOG_DIR, RUNS_DIR } = datadir;

const dirs: string[] = [];
const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'skydive-store-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('app notes', () => {
  it('normalizes app keys and suggests shown names', () => {
    expect(appKey('  Mail.APP ')).toBe('mail');
    expect(appKey('Terminal.exe')).toBe('terminal');
    expect(appKey('Mailspring')).toBe('mailspring');
    expect(appKey('   ')).toBe('');
    expect(shownNameHint('Mail', [['Mail.app', 'Courrier'], ['Notes.app', 'Notes']])).toBe('Courrier');
    expect(shownNameHint('Mail', [['Mail.app', 'Mail']])).toBeNull();
    expect(shownNameHint('', [['Mail.app', 'Courrier']])).toBeNull();
    expect(shownNameHint('Mail', [['Other.app', 'Courrier']])).toBeNull();
  });
  it('adds, matches case/bundle-insensitively, and returns stored name with notes', async () => {
    const notes = new AppNotes(join(tempDir(), 'app-notes.json'));
    expect(notes.forApp('Mail')).toBeNull();
    expect(await notes.add('Mail', '  Sign with Best, Sam  ')).toEqual(['Mail', ['Sign with Best, Sam']]);
    expect(await notes.add('mail.app', 'Reply in French')).toEqual(['Mail', ['Sign with Best, Sam', 'Reply in French']]);
    expect(notes.forApp('MAIL.EXE')).toEqual(['Mail', ['Sign with Best, Sam', 'Reply in French']]);
    expect(notes.forApp('Mailspring')).toBeNull();
    expect(notes.forApp(null)).toBeNull();
    expect(notes.all()).toEqual({ Mail: ['Sign with Best, Sam', 'Reply in French'] });
    await expect(notes.add('Mail', 'Sign with Best, Sam')).rejects.toThrow(/already has that note/);
    await expect(notes.add('Mail', 'sign with best, sam')).resolves.toEqual(['Mail', ['Sign with Best, Sam', 'Reply in French', 'sign with best, sam']]);
    // file is owner-only JSON version 1
    const path = join(dirs[0], 'app-notes.json');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    expect(raw.version).toBe(1);
    expect(raw.apps.Mail.length).toBe(3);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
  it('enforces the caps: note length, line count, app count, blank and control characters', async () => {
    const notes = new AppNotes(join(tempDir(), 'app-notes.json'));
    await expect(notes.add('', 'x')).rejects.toThrow(/app name is empty/);
    await expect(notes.add('Mail', '   ')).rejects.toThrow(/note is empty/);
    await expect(notes.add('Mail', 'a\nb')).rejects.toThrow(/plain text/);
    await expect(notes.add('Mail\tX', 'x')).rejects.toThrow(/printable/);
    await expect(notes.add('A'.repeat(257), 'x')).rejects.toThrow(/at most 256/);
    await expect(notes.add('Mail', 'x'.repeat(MAX_CHARS + 1))).rejects.toThrow(/at most 200/);
    await notes.add('Mail', 'x'.repeat(MAX_CHARS));
    for (let i = 1; i < MAX_LINES; i++) await notes.add('Mail', `line ${i}`);
    await expect(notes.add('Mail', 'one too many')).rejects.toThrow(/already has 5 notes/);
    for (let a = 0; a < MAX_APPS - 1; a++) await notes.add(`App${a}`, 'note');
    await expect(notes.add('AppExtra', 'note')).rejects.toThrow(/at most 10 apps/);
    expect(Object.keys(notes.all()).length).toBe(MAX_APPS);
  });
  it('removes one app, clears all, and ignores a missing file', async () => {
    const notes = new AppNotes(join(tempDir(), 'nested', 'app-notes.json'));
    await notes.add('Mail', 'one');
    await notes.add('Notes', 'two');
    expect(await notes.remove('mail.app')).toBe('Mail');
    expect(await notes.remove('Mail')).toBeNull();
    expect(await notes.remove('  ')).toBeNull();
    expect(notes.all()).toEqual({ Notes: ['two'] });
    await notes.clear();
    expect(notes.all()).toEqual({});
    await notes.clear(); // idempotent
    expect(existsSync(join(dirs[0], 'nested', 'app-notes.json'))).toBe(false);
    expect(statSync(join(dirs[0], 'nested')).mode & 0o777).toBe(0o700);
  });
  it('reads hand-edited files defensively: drops bad entries, caps, and reports corruption', async () => {
    const dir = tempDir();
    const path = join(dir, 'app-notes.json');
    const notes = new AppNotes(path);
    writeFileSync(path, JSON.stringify({
      version: 1,
      apps: {
        Mail: ['ok', '  ', 'x'.repeat(201), 5, 'second', 'third', 'fourth', 'fifth', 'sixth'],
        '': ['bad name'],
        Slack: 'not a list',
      },
    }));
    expect(notes.all()).toEqual({ Mail: ['ok', 'second', 'third', 'fourth', 'fifth'] });
    writeFileSync(path, '{not json');
    expect(notes.forApp('Mail')).toBeNull();
    expect(() => notes.all()).toThrow(/cannot read/);
    writeFileSync(path, JSON.stringify({ version: 2, apps: {} }));
    expect(() => notes.all()).toThrow(/unsupported app-notes version/);
    writeFileSync(path, JSON.stringify({ apps: [] }));
    expect(() => notes.all()).toThrow(/no apps table/);
    // a corrupt file blocks writes (never silently overwritten)
    await expect(notes.add('Mail', 'x')).rejects.toThrow(/unsupported|no apps table|cannot read/);
  });
  it('serializes concurrent writers without losing notes or leaving a lock', async () => {
    const dir = tempDir();
    const a = new AppNotes(join(dir, 'app-notes.json'));
    const b = new AppNotes(join(dir, 'app-notes.json'));
    await Promise.all([
      a.add('Mail', 'first'),
      b.add('Mail', 'second'),
      a.add('Notes', 'third'),
      b.add('Mail', 'fourth'),
    ]);
    const all = a.all();
    expect(all.Mail.sort()).toEqual(['first', 'fourth', 'second']);
    expect(all.Notes).toEqual(['third']);
    expect(existsSync(join(dir, 'app-notes.json.lock'))).toBe(false);
  });
});

describe('datadir doctor', () => {
  it('formats sizes', () => {
    expect(human(0)).toBe('0 B');
    expect(human(1023)).toBe('1023 B');
    expect(human(1024)).toBe('1 KB');
    expect(human(1536)).toBe('2 KB');
    expect(human(1024 * 1024)).toBe('1.0 MB');
    expect(human(1024 * 1024 * 1.25)).toBe('1.3 MB');
  });
  it('reports privacy from mode bits and writability by trying', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'private'), { mode: 0o700 });
    mkdirSync(join(dir, 'shared'), { mode: 0o755 });
    expect(privacy(join(dir, 'private'), 'linux', process.getuid())).toEqual(['private', 'mode 0700']);
    expect(privacy(join(dir, 'shared'), 'linux', process.getuid())).toEqual(['shared', 'mode 0755: other users can read it']);
    expect(privacy(join(dir, 'missing'), 'linux', process.getuid())).toEqual(['missing', 'not created yet']);
    expect(privacy(join(dir, 'shared'), 'win32', process.getuid())).toEqual(['private', "your user profile's access rules apply"]);
    expect(privacy(join(dir, 'private'), 'linux', 99999)).toEqual(['shared', 'owned by user ' + statSync(join(dir, 'private')).uid + ', not you']);
    expect(writable(join(dir, 'private'))).toBe('writable');
    expect(writable(join(dir, 'missing'))).toBe('missing');
    expect(LOG_NAME.test('20261221-101500-abcdef.jsonl')).toBe(true);
    expect(LOG_NAME.test('20261221-101500-ABCDEF.jsonl')).toBe(false);
  });
  it('lists stores with sizes, counts and problems', () => {
    const dir = tempDir();
    expect(stores(dir)).toEqual([]);
    expect(report(dir)).toEqual([
      `\nData folder: ${dir} (private, writable; mode ${(statSync(dir).mode & 0o777).toString(8).padStart(4, '0')})`,
      '  nothing stored yet',
    ]);
    // notes: valid then invalid
    writeFileSync(join(dir, FILE_NAME), JSON.stringify({ version: 1, apps: { Mail: ['hi'] } }));
    // tasks: real SQLite db with tasks table, then a bogus db
    const db = new DatabaseSync(join(dir, TASKS_FILE));
    db.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT)');
    db.prepare('INSERT INTO tasks (title) VALUES (?)').run('one');
    db.close();
    // catalog: one good, one bad
    mkdirSync(join(dir, CATALOG_DIR));
    writeFileSync(join(dir, CATALOG_DIR, 'good.json'), JSON.stringify({ models: [] }));
    // runs: two logs and one other file
    mkdirSync(join(dir, RUNS_DIR));
    writeFileSync(join(dir, RUNS_DIR, '20261221-101500-abcdef.jsonl'), 'x');
    writeFileSync(join(dir, RUNS_DIR, '20261221-101500-123456.jsonl'), 'yy');
    writeFileSync(join(dir, RUNS_DIR, 'notes.txt'), 'ignored');
    const list = stores(dir);
    expect(list.map((s) => s.name)).toEqual([FILE_NAME, TASKS_FILE, `${CATALOG_DIR}/`, `${RUNS_DIR}/`]);
    expect(list[0]).toMatchObject({ holds: 'per-app notes', problem: '' });
    expect(list[1]).toMatchObject({ holds: 'tasks, notes and history', problem: '' });
    expect(list[2]).toMatchObject({ holds: '1 saved model list(s)', problem: '' });
    expect(list[3]).toMatchObject({ holds: '2 timing log(s)', problem: '' });
    expect(list[3].size).toBe(10); // both logs plus notes.txt (7 bytes), as the original tree size
    const lines = report(dir);
    expect(lines[0]).toContain('Data folder:');
    expect(lines.some((l) => l.includes('per-app notes'))).toBe(true);
    expect(lines.some((l) => l.includes('2 timing log(s)'))).toBe(true);
    // problems are reported
    writeFileSync(join(dir, FILE_NAME), '{broken');
    writeFileSync(join(dir, CATALOG_DIR, 'bad.json'), JSON.stringify({ nope: 1 }));
    writeFileSync(join(dir, TASKS_FILE), 'not a database');
    const broken = stores(dir);
    expect(broken[0].problem).toMatch(/is not valid JSON/);
    expect(broken[1].problem).toMatch(/cannot be opened|cannot be read/);
    expect(broken[2].problem).toBe('bad.json has no model list (it is fetched again on the next lookup)');
    expect(report(dir).some((l) => l.includes('bad.json has no model list'))).toBe(true);
  });
});

describe('app status (doctor)', () => {
  const base = {
    version: 1, checked_at: '2026-12-21T10:00:00Z', screen_recording: true, accessibility: true, microphone: 'allowed',
  };
  it('validates the readiness file', () => {
    const dir = tempDir();
    const path = join(dir, 'readiness.json');
    expect(appStatus.readStatus(path)).toBeNull();
    writeFileSync(path, JSON.stringify(base));
    expect(appStatus.readStatus(path)).toEqual(base);
    writeFileSync(path, JSON.stringify({ ...base, version: 2 }));
    expect(appStatus.readStatus(path)).toBeNull();
    writeFileSync(path, JSON.stringify({ ...base, accessibility: 'yes' }));
    expect(appStatus.readStatus(path)).toBeNull();
    writeFileSync(path, JSON.stringify({ ...base, checked_at: 5 }));
    expect(appStatus.readStatus(path)).toBeNull();
    writeFileSync(path, '[]');
    expect(appStatus.readStatus(path)).toBeNull();
    expect(appStatus.statusPath('/home/sam')).toBe('/home/sam/Library/Application Support/Freefall/readiness.json');
    expect(appStatus.installedApp(dir)).toBeNull();
  });
  it('formats ages with Python rounding', () => {
    const now = 1_800_000_000;
    const iso = (s: number) => new Date((now - s) * 1000).toISOString();
    expect(appStatus.age(iso(10), now)).toBe('just now');
    expect(appStatus.age(iso(89), now)).toBe('just now');
    expect(appStatus.age(iso(150), now)).toBe('2 min ago'); // 2.5 -> 2 (half to even)
    expect(appStatus.age(iso(210), now)).toBe('4 min ago'); // 3.5 -> 4
    expect(appStatus.age(iso(3 * 3600), now)).toBe('3 h ago');
    expect(appStatus.age(iso(2 * 86400), now)).toBe('2 days ago');
    expect(appStatus.age(iso(-50), now)).toBe('just now');
    expect(appStatus.age('not a date', now)).toBe('at an unknown time');
    expect(appStatus.age('2026-12-21T10:00:00Z', Date.parse('2026-12-21T10:00:30Z') / 1000)).toBe('just now');
  });
  it('words all-ok, missing grants, talk shortcut and missing app', () => {
    const now = 1_800_000_000;
    const ok = appStatus.report({ ...base, checked_at: new Date(now * 1000).toISOString() }, '/Applications/Freefall.app', now);
    expect(ok[0][0]).toBe("Freefall.app's own permissions (recorded by the app just now, /Applications/Freefall.app):");
    expect(ok[0][1]).toBe('  Screen Recording  ok');
    expect(ok[0][2]).toBe('  Accessibility     ok');
    expect(ok[0][3]).toBe('  Microphone        ok');
    expect(ok[0][4]).toBe('  Talk shortcut     ok');
    expect(ok[1]).toEqual([]);
    const bad = appStatus.report({
      ...base, screen_recording: false, accessibility: false, microphone: 'denied', talk_shortcut_problem: 'conflict with Spotlight', app_path: '/x/Freefall.app',
    }, null, now);
    expect(bad[0][0]).toContain('/x/Freefall.app');
    expect(bad[0][1]).toContain('MISSING');
    expect(bad[0][3]).toContain('DENIED');
    expect(bad[0][4]).toBe('  Talk shortcut     NOT WORKING: conflict with Spotlight');
    expect(bad[1].length).toBe(4);
    expect(bad[1][0]).toMatch(/Screen Recording is off for Freefall.*Screen & System Audio Recording.*quit and reopen Freefall/);
    expect(bad[1][1]).toMatch(/Accessibility is off for Freefall/);
    expect(bad[1][2]).toMatch(/microphone is off for Freefall/);
    expect(bad[1][3]).toMatch(/talk shortcut does not work: conflict with Spotlight/);
    const notAsked = appStatus.report({ ...base, microphone: 'not-asked', talk_shortcut_problem: '' }, null, now);
    expect(notAsked[0][3]).toContain('not asked yet');
    expect(notAsked[1]).toEqual([]);
    expect(appStatus.report(null, null, now)).toEqual([['Freefall.app: not found in /Applications or ~/Applications (CLI only).'], []]);
    const noCheck = appStatus.report(null, '/Applications/Freefall.app', now);
    expect(noCheck[0]).toEqual(['Freefall.app at /Applications/Freefall.app: no check recorded yet.']);
    expect(noCheck[1][0]).toMatch(/Open Freefall.app once/);
  });
  it('check() combines installed app and recorded status', () => {
    const home = tempDir();
    const [lines, fixes, found] = appStatus.check(home, 1_800_000_000);
    expect(lines).toEqual(['Freefall.app: not found in /Applications or ~/Applications (CLI only).']);
    expect(fixes).toEqual([]);
    expect(found).toBe(false);
    const p = appStatus.statusPath(home);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, JSON.stringify({ ...base, checked_at: new Date(1_800_000_000_000).toISOString() }));
    const [lines2, fixes2, found2] = appStatus.check(home, 1_800_000_000);
    expect(found2).toBe(true);
    expect(lines2[0]).toContain('recorded by the app just now');
    expect(fixes2).toEqual([]);
  });
});
