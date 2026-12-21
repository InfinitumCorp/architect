/**
 * What the brain keeps in its data folder, and whether it can still be used.
 * Ported from walidboulanouar/freefall src/freefall/datadir.py (MIT).
 * Read-only: nothing here creates, repairs or removes a file.
 */
import { readFileSync, readdirSync, statSync, existsSync, closeSync, openSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { FILE_NAME as NOTES_FILE } from './appNotes.js';

export const TASKS_FILE = 'tasks.sqlite';
export const CATALOG_DIR = 'catalog';
export const RUNS_DIR = 'runs';
/** What telemetry names a session log: YYYYMMDD-HHMMSS-xxxxxx.jsonl. */
export const LOG_NAME = /^\d{8}-\d{6}-[0-9a-f]{6}\.jsonl$/;

export interface Store {
  name: string;
  holds: string;
  size: number;
  problem: string;
}

export function human(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function treeSize(path: string): number {
  try {
    const st = statSync(path);
    if (st.isFile()) return st.size;
  } catch {
    return 0;
  }
  let total = 0;
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(path, entry.name);
    try {
      const st = statSync(full);
      if (st.isFile()) total += st.size;
      else if (st.isDirectory()) total += treeSize(full);
    } catch {
      continue;
    }
  }
  return total;
}

/** ['private' | 'shared' | 'missing', one line of why]. */
export function privacy(folder: string, platform: string = process.platform, uid: number = process.getuid?.() ?? -1): [string, string] {
  let info: import('node:fs').Stats;
  try {
    info = statSync(folder);
  } catch {
    return ['missing', 'not created yet'];
  }
  if (platform === 'win32') return ['private', "your user profile's access rules apply"];
  if (info.uid !== uid) return ['shared', `owned by user ${info.uid}, not you`];
  const mode = info.mode & 0o777;
  if (mode & 0o077) return ['shared', `mode ${mode.toString(8).padStart(4, '0')}: other users can read it`];
  return ['private', `mode ${mode.toString(8).padStart(4, '0')}`];
}

/** Say whether a file can actually be created, not whether the mode bits look right. */
export function writable(folder: string): string {
  if (!isDir(folder)) return 'missing';
  const name = join(folder, `.doctor-${randomBytes(6).toString('hex')}.tmp`);
  let fd: number;
  try {
    fd = openSync(name, 'wx', 0o600);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return `not writable (${err.code ?? err.name})`;
  }
  closeSync(fd);
  try {
    unlinkSync(name);
  } catch {
    /* best effort, as in the original */
  }
  return 'writable';
}

function notesProblem(path: string): string {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') return '';
    return `cannot be read (${err.code ?? err.name})`;
  }
  if (!text.trim()) return '';
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return 'is not valid JSON (fix or delete it, or run: freefall notes clear)';
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof (data as Record<string, unknown>).apps !== 'object' || Array.isArray((data as Record<string, unknown>).apps)) {
    return 'has no apps table (fix or delete it, or run: freefall notes clear)';
  }
  return '';
}

function tasksProblem(path: string): string {
  if (!existsSync(path)) return '';
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch (e) {
    return `cannot be opened (${e instanceof Error ? e.message : String(e)})`;
  }
  try {
    db.prepare('SELECT count(*) FROM tasks').get();
  } catch (e) {
    return `cannot be read (${e instanceof Error ? e.message : String(e)})`;
  } finally {
    db.close();
  }
  return '';
}

function catalogProblem(folder: string): string {
  if (!isDir(folder)) return '';
  let names: string[];
  try {
    names = readdirSync(folder).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return '';
  }
  for (const name of names) {
    const path = join(folder, name);
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return `${name} cannot be read (it is fetched again on the next lookup)`;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray((data as Record<string, unknown>).models)) {
      return `${name} has no model list (it is fetched again on the next lookup)`;
    }
  }
  return '';
}

/** Every store in the folder, in the order the README lists them. */
export function stores(dataDir: string): Store[] {
  const folder = expandHome(dataDir);
  const out: Store[] = [];
  const notes = join(folder, NOTES_FILE);
  if (existsSync(notes)) out.push({ name: NOTES_FILE, holds: 'per-app notes', size: treeSize(notes), problem: notesProblem(notes) });
  const tasks = join(folder, TASKS_FILE);
  if (existsSync(tasks)) out.push({ name: TASKS_FILE, holds: 'tasks, notes and history', size: treeSize(tasks), problem: tasksProblem(tasks) });
  const catalog = join(folder, CATALOG_DIR);
  if (isDir(catalog)) {
    let lists = 0;
    try {
      lists = readdirSync(catalog).filter((n) => n.endsWith('.json')).length;
    } catch {
      /* unreadable folder counts as zero lists */
    }
    out.push({ name: `${CATALOG_DIR}/`, holds: `${lists} saved model list(s)`, size: treeSize(catalog), problem: catalogProblem(catalog) });
  }
  const runs = join(folder, RUNS_DIR);
  if (isDir(runs)) {
    let logs = 0;
    try {
      logs = readdirSync(runs, { withFileTypes: true }).filter((e) => e.isFile() && LOG_NAME.test(e.name)).length;
    } catch {
      /* unreadable folder counts as zero logs */
    }
    out.push({ name: `${RUNS_DIR}/`, holds: `${logs} timing log(s)`, size: treeSize(runs), problem: '' });
  }
  return out;
}

/** The lines `freefall doctor` prints for the data folder. */
export function report(dataDir: string): string[] {
  const folder = expandHome(dataDir);
  const [priv, why] = privacy(folder);
  const lines = [`\nData folder: ${folder} (${priv}, ${writable(folder)}; ${why})`];
  const items = stores(folder);
  if (!items.length) {
    lines.push('  nothing stored yet');
    return lines;
  }
  const width = Math.max(...items.map((s) => s.name.length));
  for (const store of items) {
    const detail = store.problem ? store.problem : store.holds;
    lines.push(`  ${store.name.padEnd(width)}  ${human(store.size).padStart(8)}  ${detail}`);
  }
  return lines;
}

function expandHome(p: string): string {
  if (p === '~' || p.startsWith('~/')) return join(process.env.HOME ?? tmpdir(), p.slice(1));
  return p;
}
