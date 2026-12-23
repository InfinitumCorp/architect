import { describe, expect, it } from 'vitest';
import { runLoop, type RunDeps } from '../src/skydive/run.js';
import { ProviderError } from '../src/skydive/providers/types.js';

function mk(over: Partial<RunDeps> & { turns?: Array<(s: RunDeps['state']) => number | Error> } = {}) {
  const state: RunDeps['state'] = {
    doneSummary: null, said: [], asked: () => false, lastMutating: false, turnMutated: false,
    refusedTurn: false, strokeCapped: false, commandsThisTurn: () => 0,
  };
  const feedback: string[] = [];
  const script = over.turns ?? [(s) => { s.doneSummary = 'ok'; return 1; }];
  let i = 0;
  let t = 0;
  const deps: RunDeps = {
    cfg: { maxTurns: 4, maxSeconds: 100, doneThreshold: 0.5, earlyDoneThreshold: null, verifyDone: true, dryRun: false },
    now: () => t++,
    killswitch: { stopped: false, reason: null },
    turn: async () => {
      const r = script[Math.min(i++, script.length - 1)](state);
      if (r instanceof Error) throw r;
      return { commands: r, stopped: false };
    },
    settle: async () => false,
    waitFrames: async () => null,
    earlyDone: async () => null,
    verifyDone: async () => 0.9,
    verifyHeld: () => null,
    changes: () => 0,
    afterRepeat: () => false,
    feedback, state, resetTurn: () => {}, sleep: async () => {},
    ...over,
  } as RunDeps;
  return { deps, state, feedback };
}

describe('runLoop', () => {
  it('finishes when done verifies', async () => {
    const r = await runLoop(mk().deps);
    expect(r).toMatchObject({ status: 'done', summary: 'ok', turns: 1, commands: 1, verifiedP: 0.9 });
  });
  it('continues when the verifier disagrees, then gives up as unverified', async () => {
    const m = mk({ verifyDone: async () => 0.1 });
    const r = await runLoop(m.deps);
    expect(r.status).toBe('unverified');
    expect(r.turns).toBe(4);
    expect(m.feedback.some((f) => /not done yet/.test(f))).toBe(true);
  });
  it('refuses done when the last action changed nothing', async () => {
    let calls = 0;
    const m = mk({ settle: async () => ++calls === 1, turns: [(s) => { s.doneSummary = 'x'; return 1; }] });
    const r = await runLoop(m.deps);
    expect(r.status).toBe('done');
    expect(r.turns).toBe(2);
    expect(m.feedback[0]).toMatch(/changed nothing/);
  });
  it('stops on the killswitch and on timeout and max turns', async () => {
    const k = mk(); k.deps.killswitch.stopped = true; k.deps.killswitch.reason = 'escape';
    expect(await runLoop(k.deps)).toMatchObject({ status: 'stopped', summary: 'escape' });
    const t = mk(); t.deps.cfg.maxSeconds = -1;
    expect((await runLoop(t.deps)).status).toBe('timeout');
    const mt = mk({ turns: [() => 1] });
    expect(await runLoop(mt.deps)).toMatchObject({ status: 'max_turns', turns: 4 });
  });
  it('reports asked when the model asks the user', async () => {
    const m = mk({ turns: [(s) => { s.said.push('which one?'); return 1; }] });
    m.state.asked = () => m.state.said.length > 0;
    expect(await runLoop(m.deps)).toMatchObject({ status: 'asked', summary: 'which one?' });
  });
  it('plans a turn once more after a model blip, then ends with an error on the second', async () => {
    const blip = new ProviderError('busy', { status: 503 });
    const ok = mk({ turns: [() => blip, (s) => { s.doneSummary = 'k'; return 1; }] });
    expect((await runLoop(ok.deps)).status).toBe('done');
    const bad = mk({ turns: [() => blip] });
    const r = await runLoop(bad.deps);
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/after one retry/);
  });
  it('accepts early done and abandons the planner turn', async () => {
    const m = mk({ earlyDone: async () => 0.99, turns: [() => 1] });
    m.deps.cfg.earlyDoneThreshold = 0.9;
    m.state.turnMutated = true;
    const r = await runLoop(m.deps);
    expect(r).toMatchObject({ status: 'done', turns: 0, verifiedP: 0.99 });
  });
  it('ends with an error when frames stop arriving', async () => {
    const m = mk({ waitFrames: async () => 'no frames' });
    expect(await runLoop(m.deps)).toMatchObject({ status: 'error', error: expect.stringMatching(/no frames/) });
  });
});
