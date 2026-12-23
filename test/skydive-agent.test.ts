import { describe, expect, it } from 'vitest';
import { runAgent } from '../src/skydive/agent.js';
import { Executor, RecordingBackend } from '../src/skydive/act/executor.js';
import { SessionClock } from '../src/skydive/clock.js';
import { FakeProvider } from '../src/skydive/providers/fake.js';

const gate = { assess: async () => null, finalize: async () => ({ action: 'allow' as const }) };
const frame = { jpeg: new Uint8Array([1]), width: 1000, height: 500, t: 0 };

function setup(script: string | string[], extra: Record<string, unknown> = {}) {
  const clock = new SessionClock();
  const backend = new RecordingBackend();
  const ex = new Executor({ backend, clock, sleep: async () => {} });
  const provider = new FakeProvider('x', { script, chunk: 6 });
  const run = () =>
    runAgent({
      task: 'open the menu', provider, gate, clock, execute: (c, f) => ex.execute(c, f as any),
      frame: () => frame, sleep: async () => {}, cfg: { maxTurns: 4 }, ...extra,
    } as any);
  return { run, backend, provider };
}

describe('runAgent', () => {
  it('plans, acts and finishes on done in a single turn', async () => {
    const s = setup('click 100 100\ndone "opened"\n');
    const { result, dispatcher } = await s.run();
    expect(result).toMatchObject({ status: 'done', summary: 'opened', turns: 1, commands: 2 });
    expect(dispatcher.confirmed).toHaveLength(2);
    expect(s.backend.posted.length).toBeGreaterThan(0);
    expect(s.provider.calls[0].messages.find((m) => m.role === 'user')?.content).toBe('open the menu');
  });

  it('feeds rejected lines back into the next turn and then completes', async () => {
    const s = setup(['click 99999 99999\n', 'click 10 10\ndone "ok"\n']);
    const { result } = await s.run();
    expect(result.status).toBe('done');
    expect(result.turns).toBe(2);
    const second = s.provider.calls[1].messages.filter((m) => m.role === 'user')[1].content;
    expect(second).toMatch(/rejected/);
  });

  it('ends asked when the model speaks without finishing', async () => {
    const s = setup('say "which menu?"\n');
    const { result } = await s.run();
    expect(result).toMatchObject({ status: 'asked', summary: 'which menu?' });
  });

  it('stops at max turns when the model never says done', async () => {
    let n = 0;
    const s = setup('click 1 1\n', { changes: () => n++ });
    expect((await s.run()).result.status).toBe('max_turns');
  });

  it('stops immediately when the killswitch is set', async () => {
    const s = setup('click 1 1\n', { killswitch: { stopped: true, reason: 'escape' } });
    const { result } = await s.run();
    expect(result).toMatchObject({ status: 'stopped', summary: 'escape', commands: 0 });
    expect(s.backend.posted).toHaveLength(0);
  });
});
