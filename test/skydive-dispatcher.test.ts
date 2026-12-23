import { describe, expect, it } from 'vitest';
import { Dispatcher, type DFrame, type DGate, type DPointer } from '../src/skydive/dispatcher.js';
import { ActionTiming, SessionClock } from '../src/skydive/clock.js';
import { parseLine, type Command } from '../src/skydive/commands.js';
import { Executor, RecordingBackend } from '../src/skydive/act/executor.js';
import { TurnRules } from '../src/skydive/turnRules.js';
import { PlanTracker } from '../src/skydive/planTracker.js';
import { RepeatTracker } from '../src/skydive/frameChange.js';
import { TaskStore } from '../src/skydive/tasks.js';

const frame: DFrame = { t: 0, width: 1000, height: 500 };
const cmd = (l: string): Command => {
  const p = parseLine(l, { width: 1000, height: 500 });
  if (!p || !('verb' in p)) throw new Error(l);
  return p;
};
const allow: DGate = {
  assess: async () => null,
  finalize: async (c) => (/delete/i.test(c.raw) ? { action: 'deny', reason: 'destructive' } : { action: 'allow' }),
};

function make(over: { pointer?: DPointer | null; guide?: boolean; stopped?: () => boolean } = {}) {
  const clock = new SessionClock();
  const backend = new RecordingBackend();
  const ex = new Executor({ backend, clock, sleep: async () => {} });
  const tasks = new TaskStore(':memory:');
  const d = new Dispatcher({
    clock, rules: new TurnRules({ guide: over.guide }), plan: new PlanTracker(), repeats: new RepeatTracker(),
    tasks, gate: allow, execute: (c, f) => ex.execute(c, f as any), pointer: over.pointer ?? null,
    task: 't', isStopped: over.stopped ?? (() => false),
  });
  const timing = (c: Command) => new ActionTiming({ turn: 1, index: c.index, command: c.raw });
  return { d, backend, tasks, timing };
}

describe('Dispatcher', () => {
  it('executes an allowed click against the recording backend', async () => {
    const { d, backend, timing } = make();
    const c = cmd('click 100 100');
    await d.dispatch(c, timing(c), frame);
    expect(backend.posted.length).toBeGreaterThan(0);
    expect(d.confirmed[0]).toMatch(/\(ok\)$/);
    expect(d.timings[0].extra.verdict).toBe('allow');
  });

  it('denies via the gate without posting events', async () => {
    const { d, backend, timing } = make();
    const c = cmd('type "delete everything"');
    await d.dispatch(c, timing(c), frame);
    expect(backend.posted).toHaveLength(0);
    expect(d.confirmed[0]).toContain('denied: destructive');
  });

  it('records say, note, task and done without posting input', async () => {
    const { d, backend, tasks, timing } = make();
    for (const l of ['say "hi"', 'note "remember"', 'done "finished"']) {
      const c = cmd(l);
      await d.dispatch(c, timing(c), frame);
    }
    expect(d.said).toEqual(['hi']);
    expect(d.doneSummary).toBe('finished');
    expect(tasks.notes().join()).toContain('remember');
    expect(backend.posted).toHaveLength(0);
  });

  it('skips a repeated mutating action once the previous turn repeated', async () => {
    const { d, timing } = make();
    (d as any).d.repeats.prevActions = ['click 5 5'];
    (d as any).d.repeats.repeatStreak = 1;
    const c = cmd('click 5 5');
    await d.dispatch(c, timing(c), frame);
    expect(d.repeatBlocked).toBe(1);
    expect(d.confirmed[0]).toContain('skipped: the same action');
  });

  it('refuses acting lines in guide mode', async () => {
    const { d, backend, timing } = make({ guide: true });
    const c = cmd('click 1 1');
    await d.dispatch(c, timing(c), frame);
    expect(backend.posted).toHaveLength(0);
    expect(d.feedback[0]).toContain('Guide mode never acts');
  });

  it('skips when stopped', async () => {
    const { d, timing } = make({ stopped: () => true });
    const c = cmd('click 1 1');
    await d.dispatch(c, timing(c), frame);
    expect(d.confirmed[0]).toContain('skipped: interrupted');
  });

  it('point without a pointer lane reports an error', async () => {
    const { d, timing } = make();
    const c = cmd('point "the save button"');
    await d.dispatch(c, timing(c), frame);
    expect(d.timings[0].extra.error).toBe('no_pointer');
    expect(d.feedback[0]).toContain('point is unavailable');
  });

  it('point lane dispatches each returned line through the gate', async () => {
    const pointer: DPointer = {
      name: 'local',
      async point(_i, o) {
        const ok = await o.dispatch('click 10 10');
        return { status: ok ? 'done' : 'error', summary: () => `ran ${ok}` };
      },
    };
    const { d, backend, timing } = make({ pointer });
    const c = cmd('point "ok button"');
    await d.dispatch(c, timing(c), frame);
    expect(backend.posted.length).toBeGreaterThan(0);
    expect(d.timings).toHaveLength(2);
    expect(d.confirmed.at(-1)).toContain('ran true');
  });
});
