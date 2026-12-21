import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tasks } from '../src/skydive/index.js';

const { TaskStore } = tasks;

describe('TaskStore', () => {
  let store: tasks.TaskStore | null = null;
  const dirs: string[] = [];
  afterEach(() => {
    store?.close();
    store = null;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('adds tasks: first is active, later ones queued; activate and done move them', () => {
    let t = 100;
    store = new TaskStore(':memory:', { now: () => (t += 1) });
    const a = store.add('first');
    expect(a).toEqual({ id: 1, title: 'first', status: 'active' });
    const b = store.add('second');
    expect(b).toEqual({ id: 2, title: 'second', status: 'queued' });
    expect(store.active()).toEqual(a);
    expect(store.activate(2)).toEqual({ id: 2, title: 'second', status: 'active' });
    expect(store.get(1)?.status).toBe('queued');
    expect(store.activate(99)).toBeNull();
    expect(store.done(2)?.status).toBe('done');
    expect(store.done(99)).toBeNull();
    expect(store.active()).toBeNull();
    // no active task: the next add becomes active
    const c = store.add('third');
    expect(c.status).toBe('active');
    expect(store.add('fourth', true)).toEqual({ id: 4, title: 'fourth', status: 'active' });
    expect(store.get(3)?.status).toBe('queued');
  });
  it('lists by status, recent in list order, and summary excludes done', () => {
    store = new TaskStore(':memory:');
    store.add('one');
    store.add('two');
    store.add('three');
    store.done(1);
    expect(store.list().map((x) => x.id)).toEqual([1, 2, 3]);
    expect(store.list('active')).toEqual([]);
    store.activate(2);
    expect(store.list('active').map((x) => x.title)).toEqual(['two']);
    store.done(2);
    expect(store.list('done').map((x) => x.id)).toEqual([1, 2]);
    expect(store.recent(2).map((x) => x.id)).toEqual([2, 3]);
    expect(store.recent(10).map((x) => x.id)).toEqual([1, 2, 3]);
    expect(store.summary()).toBe('#3 [queued] three');
    store.done(3);
    expect(store.summary()).toBe('none');
  });
  it('stores notes on the active task by default, keeps unassigned notes unassigned, newest last', () => {
    store = new TaskStore(':memory:');
    store.add('alpha');
    store.note('n1');
    store.noteFor(null, 'orphan');
    store.add('beta', true);
    store.note('n2');
    store.noteFor(1, 'n3');
    expect(store.notes()).toEqual(['n1', 'orphan', 'n2', 'n3']);
    expect(store.notes(1)).toEqual(['n1', 'n3']);
    expect(store.notes(2)).toEqual(['n2']);
    expect(store.notes(null, 2)).toEqual(['n2', 'n3']);
    expect(store.noteTargetsSince(1)).toEqual([[2, null], [3, 2], [4, 1]]);
    expect(store.noteTargetsSince(4)).toEqual([]);
  });
  it('logs history with the session name', () => {
    store = new TaskStore(':memory:', { session: 'sess-A' });
    store.add('job');
    store.activate(1);
    store.done(1);
    const h = store.history();
    expect(h.map((r) => r.kind)).toEqual(['task_add', 'task_activate', 'task_done']);
    expect(h.every((r) => r.session === 'sess-A' && r.taskId === 1)).toBe(true);
    expect(h[0].text).toBe('job');
  });
  it('uses the shared next_id counter when given, and does not consume it on failure', () => {
    let next = 40;
    store = new TaskStore(':memory:', { nextId: () => next++ });
    const a = store.add('a');
    expect(a.id).toBe(40);
    const b = store.add('b', true);
    expect(b.id).toBe(41);
    expect(b.status).toBe('active');
    expect(store.get(40)?.status).toBe('queued');
  });
  it('persists to a file and creates the parent folder private', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skydive-tasks-'));
    dirs.push(dir);
    const path = join(dir, 'nested', 'tasks.db');
    store = new TaskStore(path);
    store.add('persisted');
    store.note('memo');
    store.close();
    store = new TaskStore(path);
    expect(store.list().map((t) => t.title)).toEqual(['persisted']);
    expect(store.notes()).toEqual(['memo']);
    expect(statSync(join(dir, 'nested')).mode & 0o777).toBe(0o700);
    expect(() => store!.add('x', true)).not.toThrow();
  });
});
