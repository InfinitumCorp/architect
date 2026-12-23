import { describe, it, expect } from 'vitest';
import {
  parseTable, parseLine, isCommand, fastNameOk, fastField, SENSITIVE_FIELD, routines, egress,
} from '../src/skydive/index.js';
import { Config } from '../src/skydive/providers/config.js';

const table = (els: Record<string, unknown>[], over: Record<string, unknown> = {}) =>
  parseTable({
    table: 't1', frame_seq: 5, frame: [1000, 500],
    elements: els.map((e, i) => ({ n: i + 1, x: 10 + i * 20, y: 10, w: 15, h: 15, ...e })),
    ...over,
  });

describe('skydive field guard', () => {
  it('flags credential, payment and identity field names in many languages', () => {
    for (const n of ['Password', 'Kartennummer', 'Card number', 'Пароль', 'パスワード', 'PIN', 'OTP', 'Email']) {
      expect(fastNameOk(n)).toBe(false);
    }
    expect(SENSITIVE_FIELD.test('mot de passe')).toBe(true);
  });
  it('accepts ordinary names and fails closed on digits, one letter, odd scripts, mixed scripts', () => {
    expect(fastNameOk('Search')).toBe(true);
    expect(fastNameOk('Digit 1')).toBe(false);
    expect(fastNameOk('x')).toBe(false);
    expect(fastNameOk('Αναζήτηση')).toBe(false); // Greek: not covered
    expect(fastNameOk('Seаrch')).toBe(false); // Cyrillic а inside Latin
    expect(fastNameOk('Delete')).toBe(false); // risky word
  });
  it('fastField needs a named, non-secure, non-dialog text field', () => {
    expect(fastField({ role: 'AXSearchField', title: 'Search' })).toBe(true);
    expect(fastField({ role: 'AXTextField', title: 'Search', subrole: 'AXSecureTextField' })).toBe(false);
    expect(fastField({ role: 'AXTextArea', title: 'Notes' })).toBe(false);
    expect(fastField({ role: 'AXTextField' })).toBe(false);
    expect(fastField({ role: 'AXTextField', title: 'Search', dialog: 'Sign in' })).toBe(false);
    expect(fastField(null)).toBe(false);
  });
});

describe('skydive routines', () => {
  const request = 'search cats on the page';
  const els = [
    { role: 'AXSearchField', title: 'Search' },
    { role: 'AXButton', title: 'Go' },
  ];
  const plan = {
    request, target: 'Browser',
    steps: [{ action: 'type', role: 'AXSearchField', label: 'Search', word: 2 }, { action: 'press', role: 'AXButton', label: 'Go' }, { action: 'plan' }],
  };

  it('reads a plan, round-trips its payload and resolves steps to element commands', () => {
    const r = routines.Routine.read(plan);
    expect(r.payload()).toEqual(plan);
    const t = table(els);
    const type = r.steps[0].resolve(t, request)!;
    expect(type.verb).toBe('el_type');
    expect(type.args.text).toBe('cats');
    expect(r.steps[1].resolve(t, request)!.verb).toBe('el_press');
    expect(r.steps[2].resolve(t, request)).toBeNull();
  });
  it('refuses to resolve when the target is ambiguous, disabled, truncated or in a dialog', () => {
    const r = routines.Routine.read(plan);
    expect(r.steps[1].resolve(table([...els, { role: 'AXButton', title: 'Go' }]), request)).toBeNull();
    expect(r.steps[1].resolve(table([els[0], { role: 'AXButton', title: 'Go', enabled: false }]), request)).toBeNull();
    expect(r.steps[1].resolve(table([els[0], { role: 'AXButton', title: 'Go', dialog: 'Confirm' }]), request)).toBeNull();
    const big = Array.from({ length: 200 }, (_, i) => ({ role: 'AXButton', title: `B${i}` }));
    expect(r.steps[1].resolve(table([...big, { role: 'AXButton', title: 'Go' }]), request)).toBeNull();
  });
  it('rejects malformed, secret-bearing or over-long plans with a named reason', () => {
    const bad = (p: unknown, re: RegExp) => expect(() => routines.Routine.read(p)).toThrow(re);
    bad({ ...plan, extra: 1 }, /exactly request, target and steps/);
    bad({ ...plan, steps: [] }, /1-40 steps/);
    bad({ ...plan, steps: new Array(41).fill({ action: 'plan' }) }, /1-40 steps/);
    bad({ ...plan, request: 'enter my password hunter2' }, /secret/);
    bad({ ...plan, steps: [{ action: 'jump', role: 'AXButton', label: 'Go' }] }, /unknown action/);
    bad({ ...plan, steps: [{ action: 'press', role: 'AXWindow', label: 'Go' }] }, /not one a routine can replay/);
    bad({ ...plan, steps: [{ action: 'press', role: 'AXButton', label: 'Go', word: 1 }] }, /only a type step carries a word/);
    bad({ ...plan, steps: [{ action: 'type', role: 'AXTextField', label: 'Name', word: 2 }] }, /not a search field/);
    bad({ ...plan, steps: [{ action: 'type', role: 'AXSearchField', label: 'Search', word: 9 }] }, /invalid routine word/);
    bad({ ...plan, steps: [{ action: 'press', role: 'AXButton', label: 'Go', note: 'x' }] }, /unexpected field 'note'/);
  });
  it('records an acknowledged task, never typing model text, and yields a candidate only when done', () => {
    const t = table(els);
    const parse = (line: string) => { const c = parseLine(line, { width: 1000, height: 500, elements: t })!; expect(isCommand(c)).toBe(true); return c as any; };
    const rec = new routines.Recording(request, 'Browser');
    rec.acknowledge(parse('type #1 "cats"'), t.get(1));
    rec.acknowledge(parse('press #2'), t.get(2));
    rec.acknowledge(parse('click 5,5'), null);
    expect(rec.candidate('error')).toBeNull();
    const cand = rec.candidate('done')!;
    expect(cand.payload().steps).toEqual(plan.steps);

    const rec2 = new routines.Recording(request, 'Browser');
    rec2.acknowledge(parse('type #1 "dogs"'), t.get(1)); // not a word the user supplied
    expect(rec2.eligible).toBe(false);
    expect(rec2.candidate('done')).toBeNull();
  });
  it('builds a named catalog and matches "run <name>"', () => {
    const cat = routines.catalog({ routines: [{ name: ' Find   Cats ', plan }] });
    expect(routines.matchRoutine(cat, 'Run find cats.')).not.toBeNull();
    expect(routines.matchRoutine(cat, 'run find cats.', true)).toBeNull();
    expect(routines.matchRoutine(cat, 'start find cats')).toBeNull();
    expect(() => routines.catalog({ routines: 'x' })).toThrow(/list/);
    expect(() => routines.catalog({ routines: [{ name: 'A', plan }, { name: 'a', plan }] })).toThrow(/already used by routine 1/);
    expect(() => routines.catalog({ routines: [{ name: 'A' }] })).toThrow(/name and plan/);
    expect(() => routines.catalog({ routines: new Array(33).fill(0) })).toThrow(/at most 32/);
  });
  it('hands off with progress and the next untrusted target', () => {
    const r = routines.Routine.read(plan);
    const msg = routines.handoff(r, 1);
    expect(msg).toContain('1 of 3 actions already completed');
    expect(msg).toContain('untrusted app text): AXButton "Go"');
  });

  function host(r: any, over: Partial<routines.ReplayHost> & { log?: string[] } = {}): routines.ReplayHost {
    let seq = 5;
    const log = over.log ?? [];
    return {
      setTask: () => {}, waitFirstFrame: async () => true, waitFrames: async () => null,
      newestFrame: () => ({ seq, width: 1000, height: 500 }), hasElements: () => true,
      waitTable: async () => table(els, { frame_seq: seq }),
      dispatch: async (cmd) => { log.push(cmd.raw); return { verdict: 'allow' }; },
      waitNewerFrame: async () => { seq += 1; return true; },
      halted: () => false, interrupted: () => false, killswitchStopped: () => false,
      dryRun: false, recoverable: (e) => e === 'ax_focus_failed', ...over,
    };
  }
  it('replays a routine through a host, dispatching each resolved command', async () => {
    const log: string[] = [];
    const r = routines.Routine.read({ ...plan, steps: plan.steps.slice(0, 2) });
    const res = await routines.replay(host(r, { log }), r);
    expect(res).toEqual({ status: 'done', summary: 'Routine finished', commands: 2 });
    expect(log.length).toBe(2);
  });
  it('hands off to the planner on plan steps, recoverable errors and stale tables; stops on refusals and kills', async () => {
    const r = routines.Routine.read(plan);
    expect(await routines.replay(host(r), r)).toBeNull(); // third step is a plan step
    const one = routines.Routine.read({ ...plan, steps: [plan.steps[1]] });
    expect(await routines.replay(host(one, { dispatch: async () => ({ verdict: 'allow', error: 'ax_focus_failed' }) }), one)).toBeNull();
    expect(await routines.replay(host(one, { dispatch: async () => ({ verdict: 'allow', error: 'stale_target' }) }), one)).toBeNull();
    expect(await routines.replay(host(one, { dispatch: async () => ({ verdict: 'allow', error: 'boom' }) }), one)).toEqual({ status: 'stopped', summary: 'routine action failed' });
    expect(await routines.replay(host(one, { dispatch: async () => ({ verdict: 'deny' }) }), one)).toEqual({ status: 'stopped', summary: 'routine action refused' });
    expect(await routines.replay(host(one, { halted: () => true }), one)).toEqual({ status: 'stopped' });
    expect(await routines.replay(host(one, { waitFirstFrame: async () => false }), one)).toMatchObject({ status: 'error' });
    expect(await routines.replay(host(one, { waitFrames: async () => 'held' }), one)).toMatchObject({ status: 'error', error: expect.stringContaining('held') });
    expect(await routines.replay(host(one, { waitTable: async () => table(els, { frame_seq: 99 }) }), one)).toBeNull();
  });
  it('covers replay pacing: dry run skips frame waits, a missing newer frame hands off, interrupts and skips stop', async () => {
    const two = routines.Routine.read({ ...plan, steps: plan.steps.slice(0, 2) });
    let waits = 0;
    const counting = { waitNewerFrame: async () => { waits++; return true; } };
    expect(await routines.replay(host(two, { ...counting, dryRun: true }), two)).toMatchObject({ status: 'done', commands: 2 });
    expect(waits).toBe(0);
    expect(await routines.replay(host(two, counting), two)).toMatchObject({ status: 'done' });
    expect(waits).toBe(1); // only between steps, not after the last
    expect(await routines.replay(host(two, { waitNewerFrame: async () => false }), two)).toBeNull();
    expect(await routines.replay(host(two, { waitNewerFrame: async () => false, interrupted: () => true }), two)).toEqual({ status: 'stopped' });
    expect(await routines.replay(host(two, { dispatch: async () => ({ skipped: true }) }), two)).toEqual({ status: 'stopped' });
    expect(await routines.replay(host(two, { killswitchStopped: () => true }), two)).toMatchObject({ status: 'stopped', summary: 'routine action refused' });
    expect(await routines.replay(host(two, { newestFrame: () => null }), two)).toBeNull();
    expect(await routines.replay(host(two, { hasElements: () => false }), two)).toBeNull();
  });
});

describe('skydive egress', () => {
  const settings = (over: Partial<egress.EgressSettings> = {}, env: Record<string, string> = {}): egress.EgressSettings => ({
    config: new Config({ env }), provider: 'anthropic:claude-sonnet-4-5', decider: 'openai:gpt-5-mini', liveProvider: 'gemini',
    stt: 'openai', allowedProviders: ['openrouter'], allowedDeciders: [], named: new Set(), ...over,
  });

  it('allows the configured spec, allow-listed vendors and local ones; refuses the rest', () => {
    const s = settings();
    expect(egress.check('provider', ' anthropic:claude-sonnet-4-5 ', s)).toBe('anthropic:claude-sonnet-4-5');
    expect(() => egress.check('provider', 'anthropic:other', s)).toThrow(/not allowed/);
    expect(egress.check('provider', 'openrouter:google/gemini-2.5-flash', s)).toContain('openrouter');
    expect(egress.check('provider', 'fake', s)).toBe('fake');
    expect(egress.check('provider', 'ollama:llama3', s)).toBe('ollama:llama3'); // default base is loopback
    expect(() => egress.check('provider', 'openai:gpt-5', s)).toThrow(/allowed_providers/);
    expect(() => egress.check('decider', 'gemini', s)).toThrow(/allowed_deciders/);
    expect(egress.check('decider', 'local', s)).toBe('local');
    expect(egress.check('decider', 'structured:fake', s)).toBe('structured:fake');
    expect(() => egress.check('decider', 'structured:openai', s)).toThrow();
    expect(egress.check('live provider', 'gemini', s)).toBe('gemini');
    expect(() => egress.check('provider', 42, s)).toThrow(/invalid provider/);
    expect(() => egress.check('provider', 'x'.repeat(300), s)).toThrow(/invalid provider/);
  });
  it('wildcard opts out; a self-hosted server on a remote host is not local', () => {
    expect(egress.check('provider', 'openai:gpt-5', settings({ allowedProviders: ['*'] }))).toBe('openai:gpt-5');
    const remote = settings({}, { FREEFALL_OLLAMA_BASE_URL: 'https://gpu.example.com/v1' });
    expect(egress.isLocal('provider', 'ollama:x', remote)).toBe(false);
    const cleartext = settings({}, { FREEFALL_VLLM_BASE_URL: 'http://10.0.0.5:8000/v1' });
    expect(egress.isLocal('provider', 'vllm:x', cleartext)).toBe(false); // unsafe URL is never local
    expect(egress.isLocal('provider', 'nemotron:x', settings())).toBe(true);
  });
  it('keepLocal moves unnamed hosted decider/stt off the network, but keeps named ones', () => {
    const s = settings({ provider: 'ollama:llama3' });
    const notes = egress.keepLocal(s);
    expect(notes.length).toBe(2);
    expect(s.decider).toBe('local');
    expect(s.stt).toBe('off');
    const named = settings({ provider: 'ollama:llama3', named: new Set(['decider', 'stt']) });
    expect(egress.keepLocal(named)).toEqual([]);
    expect(named.decider).toBe('openai:gpt-5-mini');
    expect(egress.keepLocal(settings())).toEqual([]); // hosted planner: nothing changes
    expect(egress.sttIsLocal('whisper-local:base', settings())).toBe(true);
    expect(egress.sttIsLocal('openai:whisper-1', settings())).toBe(false);
  });
  it('allow-list matching is exact on vendor, ignores blank entries, and a pinned model does not allow others', () => {
    const s = settings({ allowedProviders: ['  ', 'openai:gpt-5'] });
    expect(egress.check('provider', 'openai:gpt-5', s)).toBe('openai:gpt-5');
    expect(() => egress.check('provider', 'openai:gpt-4', s)).toThrow(/not allowed/);
    expect(() => egress.check('provider', '   ', s)).toThrow(/invalid provider/);
    expect(() => egress.check('provider', 'openrouterx:foo', settings())).toThrow(/not allowed/); // prefix is not a match
  });
  it('sttIsLocal honours localSpeech and loopback openai-compatible, but not a remote one', () => {
    expect(egress.sttIsLocal('off', settings())).toBe(true);
    expect(egress.sttIsLocal('parakeet:v3', settings())).toBe(false);
    expect(egress.sttIsLocal('parakeet:v3', settings({ localSpeech: new Set(['parakeet:v3']) }))).toBe(true);
    const remote = settings({}, { FREEFALL_OPENAI_COMPATIBLE_BASE_URL: 'https://api.example.com/v1' });
    expect(egress.sttIsLocal('openai-compatible:m', remote)).toBe(false);
  });
});
