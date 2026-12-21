/**
 * Per-app notes: short instructions the user wants followed in one app only.
 * Ported from walidboulanouar/freefall src/freefall/app_notes.py (MIT).
 *
 * "In Mail, sign emails with 'Best, Sam'" reaches the model only while Mail is
 * the session's target app or the frontmost app the client reports, and never
 * in any other app. Notes are the user's own words, kept in one owner-only
 * JSON file in the data folder (~/.freefall/app-notes.json). They are capped so
 * they cannot crowd the prompt, and they never change the safety rules: the
 * prompt says so, and the gate, confirmations and modes do not read them at all.
 */
import { mkdirSync, openSync, closeSync, readFileSync, renameSync, unlinkSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

export const FILE_NAME = 'app-notes.json';
export const MAX_APPS = 10;
export const MAX_LINES = 5; // per app
export const MAX_CHARS = 200; // per line
export const MAX_APP_NAME = 256;

export class AppNotesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppNotesError';
  }
}

/** Python's str.isprintable(): no control/format/separator characters except space. */
function isPrintable(s: string): boolean {
  for (const ch of s) {
    if (ch === ' ') continue;
    if (/[\p{C}\p{Z}]/u.test(ch)) return false;
  }
  return true;
}

/** How app names are compared: case, spaces and a trailing .app or .exe do not matter. */
export function appKey(name: string): string {
  let key = name.trim().toLowerCase();
  for (const suffix of ['.app', '.exe']) {
    if (key.endsWith(suffix)) key = key.slice(0, -suffix.length);
  }
  return key.trim();
}

/**
 * The name macOS shows for a running app that `app` names only by its bundle,
 * or null. `running`: (bundle file name, shown name) pairs.
 */
export function shownNameHint(app: string, running: readonly (readonly [string, string])[]): string | null {
  const key = appKey(app);
  for (const [bundle, shown] of running) {
    if (key && appKey(bundle) === key && appKey(shown) !== key) return shown;
  }
  return null;
}

function checkApp(name: unknown): string {
  if (typeof name !== 'string' || !appKey(name)) throw new AppNotesError('app name is empty');
  const trimmed = name.trim();
  if (trimmed.length > MAX_APP_NAME || !isPrintable(trimmed)) {
    throw new AppNotesError(`app name must be printable and at most ${MAX_APP_NAME} characters`);
  }
  return trimmed;
}

function checkLine(line: unknown): string {
  if (typeof line !== 'string' || !line.trim()) throw new AppNotesError('note is empty');
  const trimmed = line.trim();
  if (!isPrintable(trimmed)) throw new AppNotesError('a note is one line of plain text');
  if (trimmed.length > MAX_CHARS) throw new AppNotesError(`a note is at most ${MAX_CHARS} characters`);
  return trimmed;
}

export class AppNotes {
  readonly path: string;

  constructor(path: string) {
    this.path = expandHome(path);
  }

  static inDataDir(dataDir: string): AppNotes {
    return new AppNotes(join(expandHome(dataDir), FILE_NAME));
  }

  // ------------------------------------------------------------------ read
  private read(): Record<string, string[]> {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') return {};
      throw new AppNotesError(`cannot read ${this.path}: ${err.message}`);
    }
    const apps = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).apps : null;
    if (!apps || typeof apps !== 'object' || Array.isArray(apps)) {
      throw new AppNotesError(`cannot read ${this.path}: no apps table`);
    }
    const version = (raw as Record<string, unknown>).version ?? 1;
    if (typeof version !== 'number' || !Number.isInteger(version) || version !== 1) {
      throw new AppNotesError(`cannot read ${this.path}: unsupported app-notes version`);
    }
    // The file can be edited by hand: keep only what the caps allow.
    const out: Record<string, string[]> = {};
    for (const [rawName, lines] of Object.entries(apps as Record<string, unknown>)) {
      if (Object.keys(out).length >= MAX_APPS || !Array.isArray(lines)) continue;
      let name: string;
      try {
        name = checkApp(rawName);
      } catch {
        continue;
      }
      const kept: string[] = [];
      for (const line of lines) {
        try {
          kept.push(checkLine(line));
        } catch {
          continue;
        }
      }
      if (kept.length) out[name] = kept.slice(0, MAX_LINES);
    }
    return out;
  }

  all(): Record<string, string[]> {
    return this.read();
  }

  /** [stored app name, its notes] for `name`, or null. Never throws: a broken file means no notes. */
  forApp(name: string | null | undefined): [string, string[]] | null {
    if (!name || !appKey(name)) return null;
    let notes: Record<string, string[]>;
    try {
      notes = this.read();
    } catch {
      return null;
    }
    const key = appKey(name);
    for (const [app, lines] of Object.entries(notes)) {
      if (appKey(app) === key) return [app, lines];
    }
    return null;
  }

  // ----------------------------------------------------------------- write
  /**
   * One writer at a time: an exclusive lock file next to the notes for the
   * whole read-modify-write. Writes go through a unique temp file and an atomic
   * rename, so a reader never sees half a file.
   */
  private async locked<T>(fn: () => T): Promise<T> {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const lockPath = `${this.path}.lock`;
    const deadline = Date.now() + 10_000;
    let fd: number | null = null;
    for (;;) {
      try {
        fd = openSync(lockPath, 'wx', 0o600);
        break;
      } catch (e) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== 'EEXIST') throw err;
        // Stale lock (crashed writer) older than 30s is reclaimed.
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > 30_000) unlinkSync(lockPath);
        } catch {
          /* another writer removed it */
        }
        if (Date.now() >= deadline) {
          throw new AppNotesError('another program kept the per-app notes locked; try again');
        }
        await sleep(10);
      }
    }
    try {
      return fn();
    } finally {
      try {
        if (fd !== null) closeSync(fd);
      } finally {
        try {
          unlinkSync(lockPath);
        } catch {
          /* already gone */
        }
      }
    }
  }

  /** Replace the file atomically. Call with the lock held. */
  private write(notes: Record<string, string[]>): void {
    if (Object.keys(notes).length === 0) {
      this.unlink();
      return;
    }
    const dir = dirname(this.path);
    const tmp = join(dir, `.${this.path.split('/').pop()}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      writeFileSync(tmp, JSON.stringify({ version: 1, apps: notes }, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
      throw e;
    }
  }

  private unlink(): void {
    try {
      unlinkSync(this.path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  /**
   * Append one note for `app`; returns the app's stored name (as first added,
   * so "mail.app" adds to "Mail") and its notes.
   */
  async add(app: string, line: string): Promise<[string, string[]]> {
    const appName = checkApp(app);
    const text = checkLine(line);
    return this.locked(() => {
      const notes = this.read();
      let stored = Object.keys(notes).find((a) => appKey(a) === appKey(appName));
      if (stored === undefined) {
        if (Object.keys(notes).length >= MAX_APPS) {
          throw new AppNotesError(`notes are kept for at most ${MAX_APPS} apps; remove one first`);
        }
        stored = appName;
        notes[stored] = [];
      }
      if (notes[stored].includes(text)) {
        // Exact text only (case counts). Two equal notes add nothing.
        throw new AppNotesError(`${stored} already has that note`);
      }
      if (notes[stored].length >= MAX_LINES) {
        throw new AppNotesError(`${stored} already has ${MAX_LINES} notes; remove some first`);
      }
      notes[stored].push(text);
      this.write(notes);
      return [stored, [...notes[stored]]] as [string, string[]];
    });
  }

  /** Forget every note for `app`; returns its stored name, or null when it had none. */
  async remove(app: string): Promise<string | null> {
    if (!appKey(app)) return null;
    return this.locked(() => {
      const notes = this.read();
      const stored = Object.keys(notes).find((a) => appKey(a) === appKey(app));
      if (stored === undefined) return null;
      delete notes[stored];
      this.write(notes);
      return stored;
    });
  }

  /** Delete the notes file (all apps). */
  async clear(): Promise<void> {
    await this.locked(() => {
      this.unlink();
    });
  }
}

function expandHome(p: string): string {
  if (p === '~' || p.startsWith('~/')) return join(process.env.HOME ?? tmpdir(), p.slice(1));
  return p;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
