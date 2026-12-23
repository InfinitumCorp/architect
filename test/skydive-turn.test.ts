import { describe, expect, it } from 'vitest';
import { runTurn } from '../src/skydive/turn.js';
import { Dispatcher, type DGate } from '../src/skydive/dispatcher.js';
import { SessionClock } from '../src/skydive/clock.js';
import { LineParser } from '../src/skydive/commands.js';
import { Executor, RecordingBackend } from '../src/skydive/act/executor.js';
import { TurnRules } from '../src/skydive/turnRules.js';
import { PlanTracker } from '../src/skydive/planTracker.js';
import { RepeatTracker } from '../src/skydive/frameChange.js';
import { TaskStore } from '../src/skydive/tasks.js';
import { FakeProvider } from '../src/skydive/providers/fake.js';

const gate: DGate = { assess: async () => null, finalize: async () => ({ action: 'allow' }) };

function setup(script: string, opts: { stopAfter?: number } = {}) {
  const clock = new SessionClock();
  const backend = new RecordingBackend();
  const ex = new Executor({ backend, clock, sleep: async () => {} });
  let stopped = false;
  const dispatcher = new Dispatcher({
    clock, rules: new TurnRules({}), plan: new PlanTracker(), repeats: new RepeatTracker(),
    tasks: new TaskStore(':memory:'), gate, execute: (c, f) => ex.execute(c, f as any),
    task: 't', isStopped: () => stopped,
  });
  const provider = new FakeProvider('x', { script, chunk: 5 });
  const frame = { jpeg: new Uint8Array([1]), width: 1000, height: 500, t: 0 };
  const run = () =>
    runTurn({
      provider, dispatcher, clock, messages: [{ role: 'user', content: 'go' }], frames: [frame], frame,
      parser: new LineParser(1000, 500), turn: 1, requestT: 0, obsT: 0, isStopped: () => stopped,
    });
  return { run, dispatcher, backend, stop: () => { stopped = true; }, opts };
}

describe('runTurn', () => {
  it('streams a reply, dispatches each line in order and stops at done', async () => {
    const s = setup('click 100 100\nsay "hi"\ndone "ok"\nclick 5 5\n');
    const r = await s.run();
    expect(r.commands).toBe(3);
    expect(r.mutated).toBe(true);
    expect(s.dispatcher.doneSummary).toBe('ok');
    expect(s.dispatcher.said).toEqual(['hi']);
    expect(s.dispatcher.confirmed).toHaveLength(3);
    expect(s.backend.posted.length).toBeGreaterThan(0);
  });

  it('feeds rejected lines back and flags replies with no commands', async () => {
    const s = setup('click 99999 99999\n');
    const r = await s.run();
    expect(r.commands).toBe(0);
    expect(s.dispatcher.feedback.some((f) => f.startsWith('rejected'))).toBe(true);
    expect(s.dispatcher.feedback.some((f) => /no valid command/.test(f))).toBe(true);
  });

  it('dispatches a final line that has no trailing newline', async () => {
    const s = setup('say "a"\nsay "b"');
    const r = await s.run();
    expect(r.commands).toBe(2);
    expect(s.dispatcher.said).toEqual(['a', 'b']);
  });

  it('runs nothing and reports stopped when interrupted', async () => {
    const s = setup('click 1 1\nclick 2 2\n');
    s.stop();
    const r = await s.run();
    expect(r.stopped).toBe(true);
    expect(r.commands).toBe(0);
    expect(s.backend.posted).toHaveLength(0);
  });
});
