/**
 * Task store (SQLite): active / queued / done tasks, notes and history.
 * Ported from walidboulanouar/freefall src/freefall/tasks/__init__.py (MIT).
 * Uses Node's built-in node:sqlite (DatabaseSync), same schema as the original.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','queued','done')),
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  text TEXT NOT NULL,
  created REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  session TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  created REAL NOT NULL
);
`;

export type TaskStatus = 'active' | 'queued' | 'done';

export interface Task {
  id: number;
  title: string;
  status: TaskStatus;
}

export interface TaskStoreOptions {
  /** Where new task ids come from (a shared counter, so an id is never reused). */
  nextId?: () => number;
  session?: string;
  /** Injectable wall clock (seconds), for tests. */
  now?: () => number;
}

interface TaskRow {
  id: number;
  title: string;
  status: TaskStatus;
}

function toTask(row: unknown): Task {
  const r = row as TaskRow;
  return { id: Number(r.id), title: String(r.title), status: r.status };
}

export class TaskStore {
  private readonly db: DatabaseSync;
  private readonly session: string;
  private readonly nextId?: () => number;
  private readonly now: () => number;

  constructor(path: string = ':memory:', options: TaskStoreOptions = {}) {
    const inMemory = path === ':memory:';
    if (!inMemory) {
      // Private like the brain's control socket, which shares this folder.
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
    this.session = options.session ?? '';
    this.nextId = options.nextId;
    this.now = options.now ?? (() => Date.now() / 1000);
    if (inMemory) {
      // Sessions publish notes for every task. The rowid already orders each task's notes by id.
      this.db.exec('CREATE INDEX IF NOT EXISTS notes_by_task ON notes(task_id)');
    }
  }

  close(): void {
    this.db.close();
  }

  private activeRow(): Task | null {
    const r = this.db
      .prepare("SELECT id, title, status FROM tasks WHERE status='active' ORDER BY updated DESC")
      .get();
    return r ? toTask(r) : null;
  }

  private deactivate(): void {
    this.db.prepare("UPDATE tasks SET status='queued', updated=? WHERE status='active'").run(this.now());
  }

  add(title: string, activate = false): Task {
    const now = this.now();
    // The id first: if asking for it fails, nothing has changed yet, and the
    // active task stays active.
    const newId = this.nextId ? this.nextId() : null; // null: AUTOINCREMENT
    let status: TaskStatus = 'queued';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (activate || this.activeRow() === null) {
        this.deactivate();
        status = 'active';
      }
      const res = this.db
        .prepare('INSERT INTO tasks (id, title, status, created, updated) VALUES (?,?,?,?,?)')
        .run(newId, title, status, now, now);
      this.db.exec('COMMIT');
      const id = Number(res.lastInsertRowid);
      this.log('task_add', title, id);
      return { id, title, status };
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  activate(taskId: number): Task | null {
    if (this.get(taskId) === null) return null;
    this.deactivate();
    this.db.prepare("UPDATE tasks SET status='active', updated=? WHERE id=?").run(this.now(), taskId);
    this.log('task_activate', '', taskId);
    return this.get(taskId);
  }

  done(taskId: number): Task | null {
    if (this.get(taskId) === null) return null;
    this.db.prepare("UPDATE tasks SET status='done', updated=? WHERE id=?").run(this.now(), taskId);
    this.log('task_done', '', taskId);
    return this.get(taskId);
  }

  get(taskId: number): Task | null {
    const r = this.db.prepare('SELECT id, title, status FROM tasks WHERE id=?').get(taskId);
    return r ? toTask(r) : null;
  }

  active(): Task | null {
    return this.activeRow();
  }

  list(status?: TaskStatus | null): Task[] {
    if (status) {
      return this.db.prepare('SELECT id, title, status FROM tasks WHERE status=? ORDER BY id').all(status).map(toTask);
    }
    return this.db.prepare('SELECT id, title, status FROM tasks ORDER BY id').all().map(toTask);
  }

  /** The last tasks, in the same order as list(). */
  recent(limit: number): Task[] {
    return this.db
      .prepare('SELECT id, title, status FROM tasks ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map(toTask)
      .reverse();
  }

  /** Notes are append-only. Return new note ids and their targets without loading the text. */
  noteTargetsSince(noteId: number): [number, number | null][] {
    return this.db
      .prepare('SELECT id, task_id FROM notes WHERE id > ? ORDER BY id')
      .all(noteId)
      .map((r) => {
        const row = r as { id: number; task_id: number | null };
        return [Number(row.id), row.task_id === null ? null : Number(row.task_id)] as [number, number | null];
      });
  }

  note(text: string, taskId: number | null = null): void {
    let target = taskId;
    if (target === null) {
      const a = this.active();
      target = a ? a.id : null;
    }
    this.noteFor(target, text);
  }

  /** Save to the chosen task. An unassigned note stays unassigned. */
  noteFor(taskId: number | null, text: string): void {
    this.db.prepare('INSERT INTO notes (task_id, text, created) VALUES (?,?,?)').run(taskId, text, this.now());
  }

  notes(taskId: number | null = null, limit = 10): string[] {
    if (taskId === null) {
      return this.db
        .prepare('SELECT text FROM notes ORDER BY id DESC LIMIT ?')
        .all(limit)
        .map((r) => String((r as { text: string }).text))
        .reverse();
    }
    return this.db
      .prepare('SELECT text FROM notes WHERE task_id=? ORDER BY id DESC LIMIT ?')
      .all(taskId, limit)
      .map((r) => String((r as { text: string }).text))
      .reverse();
  }

  log(kind: string, text: string, taskId: number | null = null): void {
    this.db
      .prepare('INSERT INTO history (task_id, session, kind, text, created) VALUES (?,?,?,?,?)')
      .run(taskId, this.session, kind, text, this.now());
  }

  /** History rows, oldest first; for tests and diagnostics. */
  history(taskId: number | null = null): { taskId: number | null; session: string; kind: string; text: string }[] {
    const rows = taskId === null
      ? this.db.prepare('SELECT task_id, session, kind, text FROM history ORDER BY id').all()
      : this.db.prepare('SELECT task_id, session, kind, text FROM history WHERE task_id=? ORDER BY id').all(taskId);
    return rows.map((r) => {
      const row = r as { task_id: number | null; session: string; kind: string; text: string };
      return { taskId: row.task_id === null ? null : Number(row.task_id), session: row.session, kind: row.kind, text: row.text };
    });
  }

  summary(): string {
    const rows = this.db.prepare("SELECT id, title, status FROM tasks WHERE status!='done' ORDER BY id").all();
    const lines = rows.map((r) => {
      const t = toTask(r);
      return `#${t.id} [${t.status}] ${t.title}`;
    });
    return lines.join('\n') || 'none';
  }
}
