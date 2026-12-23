import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PROTOCOL, EVENT_TYPES, MODES, DEFAULT_MODE, CAPABILITIES, MEDIA_HEADER_BYTES, validateDef, validateEnvelope,
  validateBrainEnvelope, eventsFor, brainFrame, encodeMedia, decodeMedia,
  SessionDispatch, ownerProof, routineCatalog, matchRoutine, RoutineError,
  Brain, DryRunSink, Gate, KillSwitch, Delta, REFUSED_STUCK, parseLine, Command, lockPath,
  type Planner, type CommandSink,
} from '../src/skydive/index.js';

describe('skydive protocol schema', () => {
  it('exposes the v1 contract', () => {
    expect(PROTOCOL['x-version']).toBe(1);
    expect(DEFAULT_MODE).toBe('dry-run');
    expect(MODES).toEqual(['dry-run', 'background', 'drive', 'guide']);
    expect(CAPABILITIES).toContain('routines');
    expect(EVENT_TYPES).toContain('session.create');
    expect(MEDIA_HEADER_BYTES).toBe(13);
  });
  it('every schema example validates against its own definition', () => {
    let n = 0;
    for (const [name, def] of Object.entries<any>(PROTOCOL['$defs'])) {
      for (const ex of def.examples ?? []) {
        const r = validateDef(name, ex);
        expect(r.errors, `${name}: ${JSON.stringify(ex)}`).toEqual([]);
        n++;
      }
    }
    expect(n).toBeGreaterThan(30);
  });
  it('every event type is carried by some definition, and each side has events', () => {
    const all = new Set([...eventsFor('client-to-brain'), ...eventsFor('brain-to-client')]);
    for (const t of EVENT_TYPES) expect(all.has(t), t).toBe(true);
    expect(eventsFor('client-to-brain')).toContain('session.create');
    expect(eventsFor('brain-to-client')).toContain('computer.commands');
  });
  it('rejects unknown fields, bad enums, bounds and patterns', () => {
    const base = { mode: 'dry-run', modes: ['dry-run'] };
    expect(validateDef('SessionCreate', base).ok).toBe(true);
    expect(validateDef('SessionCreate', { ...base, extra: 1 }).errors.join()).toMatch(/unknown field 'extra'/);
    expect(validateDef('SessionCreate', { ...base, mode: 'yolo' }).ok).toBe(false);
    expect(validateDef('SessionCreate', { modes: [] }).errors.join()).toMatch(/missing required 'mode'/);
    expect(validateDef('SessionCreate', { ...base, owner_nonce: 'short' }).ok).toBe(false);
    expect(validateDef('SessionCreate', { ...base, owner_nonce: 'a'.repeat(40) }).ok).toBe(true);
    expect(validateDef('SessionCreate', { ...base, client: 'x'.repeat(129) }).ok).toBe(false);
    expect(() => validateDef('Nope', {})).toThrow(/unknown protocol definition/);
  });
  it('validates envelopes: type decides which payload applies', () => {
    expect(validateEnvelope({ type: 'session.create', data: { mode: 'drive', modes: ['drive'] } }).ok).toBe(true);
    expect(validateEnvelope({ type: 'session.create', data: { mode: 'bogus', modes: [] } }).ok).toBe(false);
    expect(validateEnvelope({ type: 'unknown.event', data: {} }).ok).toBe(false);
    expect(validateEnvelope({ type: 'input.audio.end', data: { x: 1 } }).ok).toBe(false);
    expect(validateEnvelope({ data: {} }).errors.join()).toMatch(/missing required 'type'/);
    expect(validateEnvelope('nope').ok).toBe(false);
  });
  it('brain frames need id, session and ts', () => {
    const f = brainFrame('error', { code: 'bad_command', message: 'x' }, 's1', 1700000000000);
    expect(validateBrainEnvelope(f).ok).toBe(true);
    expect(validateBrainEnvelope({ type: 'error', data: { code: 'x', message: 'y' } }).ok).toBe(false);
    expect(f.session).toBe('s1');
  });
  it('encodes and decodes the 13-byte big-endian media header', () => {
    const payload = new Uint8Array([1, 2, 3]);
    const buf = encodeMedia({ kind: 1, ts: 12.5, seq: 7 }, payload);
    expect(buf.length).toBe(16);
    expect([...buf.slice(0, 9)]).toEqual([1, 0x40, 0x29, 0, 0, 0, 0, 0, 0]);
    const d = decodeMedia(buf);
    expect(d.header).toEqual({ kind: 1, ts: 12.5, seq: 7 });
    expect([...d.payload]).toEqual([1, 2, 3]);
    expect(() => decodeMedia(new Uint8Array(5))).toThrow(/shorter/);
    expect(() => encodeMedia({ kind: 9, ts: 0, seq: 0 }, payload)).toThrow(/unknown media kind/);
  });
});

describe('skydive session dispatch', () => {
  const create = (extra: Record<string, unknown> = {}) => ({ type: 'session.create', data: { mode: 'dry-run', modes: ['dry-run', 'guide'], capabilities: ['routines'], ...extra } });
  it('requires session.create first, validates frames, negotiates routines', async () => {
    const d = new SessionDispatch('sess-1');
    expect((await d.handle(JSON.stringify({ type: 'confirm.reply', data: { confirm_id: 'c', approved: true } })))[0].data.code).toBe('no_session');
    expect((await d.handle('{not json'))[0].data.code).toBe('bad_json');
    expect((await d.handle({ type: 'session.create', data: { mode: 'yolo', modes: [] } }))[0].data.code).toBe('bad_frame');
    expect((await d.handle(create({ mode: 'drive' })))[0].data.code).toBe('bad_mode');
    const [created] = await d.handle(create({ platform: 'linux', capture: 'app', target_app: 'Notes' }));
    expect(created.type).toBe('session.created');
    expect(created.data.routines).toBe(true);
    expect(created.session).toBe('sess-1');
    expect(d.state).toMatchObject({ created: true, platform: 'linux', capture: 'app', targetApp: 'Notes', confirmations: true });
    expect((await d.handle(create()))[0].data.code).toBe('already_created');
  });
  it('proves the owner token only when the client sends a nonce', async () => {
    const nonce = 'n'.repeat(32);
    const d = new SessionDispatch('s', {}, { ownerToken: 'tok', brain: 'skydive/test', provider: 'fake:demo', decider: 'local' });
    const [c] = await d.handle(create({ owner_nonce: nonce }));
    expect(c.data.owner_proof).toBe(ownerProof('tok', nonce));
    expect(c.data.owner_proof).toMatch(/^[0-9a-f]{64}$/);
    expect(c.data).toMatchObject({ brain: 'skydive/test', provider: 'fake:demo', decider: 'local', stt: null, voice_local: false });
    const [n] = await new SessionDispatch('s2', {}, { ownerToken: 'tok' }).handle(create());
    expect('owner_proof' in n.data).toBe(false);
  });
  it('routines.set needs the capability and a valid catalog; run <name> matches', async () => {
    const d = new SessionDispatch('s');
    await d.handle(create({ capabilities: [] }));
    expect((await d.handle({ type: 'routines.set', data: { routines: [] } }))[0].data.code).toBe('no_routines');
    const d2 = new SessionDispatch('s');
    await d2.handle(create());
    const plan = { request: 'Mail', target: 'Mail', steps: [{ action: 'press', role: 'AXButton', label: 'Get Mail' }] };
    expect(await d2.handle({ type: 'routines.set', data: { routines: [{ name: 'Morning  Mail', plan }] } })).toEqual([]);
    expect(matchRoutine(d2.state.routines, 'run morning mail.')).toEqual(plan);
    expect(matchRoutine(d2.state.routines, 'Run Morning Mail')).toEqual(plan);
    expect(matchRoutine(d2.state.routines, 'run morning mail.', true)).toBeNull();
    expect(matchRoutine(d2.state.routines, 'open morning mail')).toBeNull();
    expect(matchRoutine(d2.state.routines, 'run other')).toBeNull();
  });
  it('validates routine catalogs', () => {
    const plan = { steps: [] };
    expect(() => routineCatalog({ routines: 'x' })).toThrow(RoutineError);
    expect(() => routineCatalog({ routines: Array.from({ length: 33 }, (_, i) => ({ name: `r${i}`, plan })) })).toThrow(/at most 32/);
    expect(() => routineCatalog({ routines: [{ name: 'a', plan }, { name: ' A ', plan }] })).toThrow(/already used by routine 1/);
    expect(() => routineCatalog({ routines: [{ name: 'a' }] })).toThrow(/exactly name and plan/);
    expect(() => routineCatalog({ routines: [{ name: 'x'.repeat(81), plan }] })).toThrow(/at most 80/);
    expect(() => routineCatalog({ routines: [{ name: 'a\u200Bb', plan }] })).toThrow(/printable/);
    expect(() => routineCatalog({ routines: [{ name: 'a\u2028b', plan }] })).toThrow(/printable/);
    expect(() => routineCatalog({ routines: [{ name: 'a', plan: {} }] })).toThrow(/list of steps/);
    expect(routineCatalog({ routines: [] }).size).toBe(0);
  });
  it('routes text, confirmations, nacks and task actions to hooks and state', async () => {
    const seen: any = { text: [], confirm: [], nack: [] };
    const d = new SessionDispatch('s', {
      onText: (t, _s, ro) => void seen.text.push([t, ro]),
      onConfirm: (id, ok) => void seen.confirm.push([id, ok]),
      onNack: (data) => void seen.nack.push(data.scope),
    });
    await d.handle(create());
    await d.handle({ type: 'input.text.append', data: { text: 'run it', routine_only: true } });
    expect(seen.text).toEqual([['run it', true]]);
    const req = d.confirmRequest('c1', { cmd_id: 'k1', summary: 'press return (send)', countdown_s: 60 });
    expect(req.type).toBe('confirm.request');
    expect(await d.handle({ type: 'confirm.reply', data: { confirm_id: 'c1', approved: true } })).toEqual([]);
    expect(seen.confirm).toEqual([['c1', true]]);
    expect((await d.handle({ type: 'confirm.reply', data: { confirm_id: 'c1', approved: true } }))[0].data.code).toBe('unknown_confirm');
    await d.handle({ type: 'computer.input.nack', data: { scope: 'escape', cmd_ids: [], released: [] } });
    expect(seen.nack).toEqual(['escape']);
    await d.handle({ type: 'task.activate', data: { task_id: 't1' } });
    await d.handle({ type: 'task.finish', data: { task_id: 't1' } });
    expect(d.state.tasks.get('t1')).toBe('finished');
  });
});

async function* reply(...chunks: Array<string | Delta>) {
  for (const c of chunks) yield c;
}
const scripted = (turns: Array<Array<string | Delta>>): Planner => (req) => reply(...(turns[req.turn - 1] ?? ['done "ran out"\n']));

describe('skydive brain loop', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const home = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-'));
    dirs.push(d);
    return d;
  };

  it('runs a streamed plan in dry-run: plans every command, posts nothing, lock untouched', async () => {
    const h = home();
    const sink = new DryRunSink();
    const brain = new Brain(scripted([['click 10 ', '20\nty', 'pe "hello"\n', 'done "typed"\n']]), sink, new Gate(), { lockHome: h });
    const r = await brain.run('type hello');
    expect(r).toMatchObject({ status: 'done', summary: 'typed', turns: 1, commands: 2 });
    expect(sink.planned).toEqual(['click 10 20', 'type "hello"']);
    expect(fs.existsSync(lockPath(h))).toBe(false);
  });
  it('plans over several turns and feeds refusals back to the planner', async () => {
    const seen: string[][] = [];
    const planner: Planner = (req) => {
      seen.push(req.feedback);
      return reply(req.turn === 1 ? 'click 99999 99999\nmove 5 5\n' : 'done "ok"\n');
    };
    const sink = new DryRunSink();
    const r = await new Brain(planner, sink, new Gate(), { width: 100, height: 100 }).run('t');
    expect(r.status).toBe('done');
    expect(r.turns).toBe(2);
    expect(seen[1].join()).toMatch(/outside screenshot/);
    expect(sink.planned).toEqual(['move 5 5']);
  });
  it('dedups a replayed chunk so a command runs once, and a repeated plain line runs twice', async () => {
    const sink = new DryRunSink();
    const planner = scripted([[new Delta('click 1 1\n', 0), new Delta('click 1 1\n', 0), new Delta('click 2 2\ndone "x"\n', 10)]]);
    expect((await new Brain(planner, sink).run('t')).status).toBe('done');
    expect(sink.planned).toEqual(['click 1 1', 'click 2 2']);
    const sink2 = new DryRunSink();
    await new Brain(scripted([['scroll 5 5 0 -3\nscroll 5 5 0 -3\ndone "x"\n']]), sink2).run('t');
    expect(sink2.planned.length).toBe(2);
  });
  it('stops the turn when a streamed reply restarts with different lines', async () => {
    const sink = new DryRunSink();
    const r = await new Brain(scripted([[new Delta('click 1 1\n', 0, 0), new Delta('click 9 9\n', 0, 1)], ['done "re-read"\n']]), sink).run('t');
    expect(sink.planned).toEqual(['click 1 1']);
    expect(r.status).toBe('done');
    expect(r.turns).toBe(2);
  });
  it('Guide mode never acts and ends stuck after repeated refusals', async () => {
    const sink = new DryRunSink();
    const brain = new Brain(scripted([['say "look here"\npoint 5 5 "there"\n'], ['click 5 5\n'], ['click 5 5\n'], ['click 5 5\n']]), sink, new Gate(), { mode: 'guide' });
    expect(brain.refuses(parseLine('click 1 1') as Command)).toBe(true);
    expect(brain.refuses(parseLine('say "x"') as Command)).toBe(false);
    const r = await brain.run('t');
    expect(brain.said).toEqual(['look here']);
    expect(r.status).toBe('stuck');
    expect(r.summary).toBe(REFUSED_STUCK);
    expect(r.refused.length).toBeGreaterThan(0);
    // point_at is a "show" line: allowed, and it reaches the sink as a planned show, not an action.
    expect(sink.planned).toEqual(['point 5 5 "there"']);
  });
  it('denies dangerous typing and skips the rest of the turn', async () => {
    const sink = new DryRunSink();
    const r = await new Brain(scripted([['type "sudo rm -rf /"\nclick 1 1\n'], ['done "stopped"\n']]), sink).run('t');
    expect(sink.planned).toEqual([]);
    expect(r.refused).toEqual(['type "sudo rm -rf /"', 'click 1 1']);
    expect(r.status).toBe('done');
  });
  it('dry-run reports would-ask; live mode asks and a missing answer is no', async () => {
    const sink = new DryRunSink();
    const seenFeedback: string[] = [];
    const planner: Planner = (req) => {
      seenFeedback.push(...req.feedback);
      return reply(req.turn === 1 ? 'type "pay now"\n' : 'done "k"\n');
    };
    await new Brain(planner, sink).run('t');
    expect(sink.planned).toEqual(['type "pay now"']);
    expect(seenFeedback.join()).toMatch(/would ask before/);

    const h = home();
    const live = new DryRunSink();
    const r = await new Brain(scripted([['type "pay now"\n'], ['done "k"\n']]), live, new Gate(), { mode: 'drive', lockHome: h }).run('t');
    expect(live.planned).toEqual([]);
    expect(r.refused).toEqual(['type "pay now"']);

    const live2 = new DryRunSink();
    const asked: string[] = [];
    await new Brain(scripted([['type "pay now"\ndone "k"\n']]), live2, new Gate(), { mode: 'drive', lockHome: h, confirm: async (c, d) => { asked.push(d.reason); return true; } }).run('t');
    expect(live2.planned).toEqual(['type "pay now"']);
    expect(asked.length).toBe(1);
  });
  it('a driving run holds the acting lock; a second run refuses to start', async () => {
    const h = home();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    async function* slow() {
      yield 'move 1 1\n';
      await gate;
      yield 'done "x"\n';
    }
    const first = new Brain(() => slow(), new DryRunSink(), new Gate(), { mode: 'drive', lockHome: h }).run('t');
    await new Promise((r) => setTimeout(r, 20));
    expect(fs.existsSync(lockPath(h))).toBe(true);
    await expect(new Brain(scripted([['done "x"\n']]), new DryRunSink(), new Gate(), { mode: 'drive', lockHome: h }).run('t')).rejects.toThrow(/Another Freefall agent is acting/);
    release();
    expect((await first).status).toBe('done');
    expect(fs.existsSync(lockPath(h))).toBe(false);
  });
  it('the kill switch stops the run and held input is released however it ends', async () => {
    const sink = new DryRunSink();
    const ks = new KillSwitch();
    const logs: string[] = [];
    async function* planner() {
      yield 'hold shift\nhold mouse left\n';
      ks.onEscape(1);
      ks.onEscape(1.2);
      yield 'click 1 1\n';
    }
    const r = await new Brain(() => planner(), sink, new Gate(), { log: (l) => logs.push(l) }, ks).run('t');
    expect(r.status).toBe('stopped');
    expect(r.summary).toBe('Esc pressed twice');
    expect(sink.planned).toEqual(['hold shift', 'hold mouse left']);
    expect(sink.releaseAll()).toEqual([]);
    expect(logs.join()).toMatch(/released held input: shift mouse:left/);
  });
  it('caps mouse strokes per turn and points while the button is held', async () => {
    const sink = new DryRunSink();
    const drags = Array.from({ length: 8 }, (_, i) => `drag ${i} 0 ${i} 9`).join('\n') + '\n';
    const fb: string[] = [];
    const r = await new Brain((req) => { fb.push(...req.feedback); return reply(req.turn === 1 ? drags : 'done "k"\n'); }, sink).run('t');
    expect(sink.planned.length).toBe(6);
    expect(fb.join()).toMatch(/stroke limit: at most 6 strokes/);
    expect(r.status).toBe('done');
    const sink2 = new DryRunSink();
    const moves = 'hold mouse left\n' + Array.from({ length: 45 }, (_, i) => `move ${i} 1`).join('\n') + '\nrelease mouse\ndone "k"\n';
    const fb2: string[] = [];
    await new Brain((req) => { fb2.push(...req.feedback); return reply(req.turn === 1 ? moves : 'done "k"\n'); }, sink2).run('t');
    expect(fb2.join()).toMatch(/at most 40 points/);
    // The release that lets go still ran, so nothing is left held.
    expect(sink2.planned).toContain('release mouse');
    expect(sink2.releaseAll()).toEqual([]);
  });
  it('tracks task lines, notes, a failing sink, planner errors, max turns and timeouts', async () => {
    const sink = new DryRunSink();
    const brain = new Brain(scripted([['task add "second"\ntask activate 1\ntask done 1\nnote "n1"\ndone "d"\n']]), sink);
    await brain.run('first');
    expect(brain.tasks.map((t) => [t.id, t.done, t.active])).toEqual([[1, true, false], [2, false, false]]);
    expect(brain.notes).toEqual(['n1']);

    const failing: CommandSink = { execute: async () => ({ ok: false, detail: 'no permission' }), releaseAll: () => [] };
    const fb: string[] = [];
    const r1 = await new Brain((req) => { fb.push(...req.feedback); return reply(req.turn === 1 ? 'click 1 1\n' : 'done "x"\n'); }, failing).run('t');
    expect(fb.join()).toMatch(/failed: no permission/);
    expect(r1.commands).toBe(0);

    async function* boom(): AsyncGenerator<string> { throw new Error('rate limited with key sk-abcdefghijkl'); yield ''; }
    const r2 = await new Brain(() => boom(), new DryRunSink()).run('t');
    expect(r2.status).toBe('error');
    expect(r2.error).not.toContain('sk-abcdefghijkl');

    const r3 = await new Brain(() => reply('move 1 1\n'), new DryRunSink(), new Gate(), { maxTurns: 3 }).run('t');
    expect(r3).toMatchObject({ status: 'max_turns', turns: 3, commands: 3 });

    const r4 = await new Brain(() => reply('move 1 1\n'), new DryRunSink(), new Gate(), { maxSeconds: -1 }).run('t');
    expect(r4.status).toBe('timeout');
  });
  it('NORM1000 planners are converted to frame pixels before they reach the sink', async () => {
    const sink = new DryRunSink();
    await new Brain(scripted([['click 500 500\ndone "k"\n']]), sink, new Gate(), { space: 'norm1000', width: 800, height: 400 }).run('t');
    expect(sink.planned).toEqual(['click 400 200 left']);
  });
});
