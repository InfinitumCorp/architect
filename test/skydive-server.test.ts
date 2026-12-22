import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { parseLine, type Command } from '../src/skydive/commands.js';
import { encodePng, crc32 } from '../src/skydive/server/png.js';
import {
  target, typeTooLong, cropPng, stale, reportedHeld, reportedName, recoverable, cmdSerial,
  clientToSession, clientFocus, confirmationSummary, WireSink, WINDOWS_DRIVE_TYPE_CHARS,
  type DecodedImage, type WireFrame, type WireSinkHost,
} from '../src/skydive/server/dispatch.js';
import {
  memoryHint, historyHint, insertText, fitOverlay, withHint, timedOut, failureMessage, failureNote,
  actingCode, pointFromClient, packMediaFrame, unpackMediaFrame, HEADER_SIZE, scripted, MissingKey,
  DryRunOnly, liveHistory, VENDOR_NAMES, HISTORY_START, MEMORY_START, MAX_MEMORY_CHARS, TASK_HISTORY,
  OVERLAY_CHARS, HISTORY_TTL_S,
} from '../src/skydive/server/session.js';
import { LockUnavailable, AgentActing } from '../src/skydive/acting.js';
import { REFUSED_STUCK } from '../src/skydive/brain.js';
import { SessionClock } from '../src/skydive/clock.js';
import { Executor, RecordingBackend } from '../src/skydive/act/executor.js';

function cmd(line: string, width = 100, height = 100): Command {
  const p = parseLine(line, { width, height });
  if (!p || !('verb' in p)) throw new Error(`parse failed: ${line}`);
  return p;
}

function mkFrame(patch: Partial<WireFrame> = {}): WireFrame {
  return {
    width: 100, height: 100, t: 10, seq: 1,
    jpeg: new Uint8Array([1, 2, 3]),
    meta: { display: 0 },
    ...patch,
  };
}

/** Decoder for tests: the "jpeg" bytes are a tiny spec of a solid RGB raster. */
function solid(r: number, g: number, b: number, width: number, height: number): DecodedImage {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set([r, g, b], i * 3);
  return { width, height, rgb };
}

describe('server/png: encoder', () => {
  it('writes a valid PNG signature, IHDR, IDAT and IEND with correct CRCs', () => {
    const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
    const png = encodePng(rgb, 2, 2);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const chunks: Array<{ type: string; data: Buffer }> = [];
    let off = 8;
    while (off < png.length) {
      const len = png.readUInt32BE(off);
      const type = png.subarray(off + 4, off + 8).toString('ascii');
      const data = png.subarray(off + 8, off + 8 + len);
      const crc = png.readUInt32BE(off + 8 + len);
      expect(crc).toBe(crc32(png.subarray(off + 4, off + 8 + len)));
      chunks.push({ type, data });
      off += 12 + len;
    }
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(chunks[0].data.readUInt32BE(0)).toBe(2);
    expect(chunks[0].data.readUInt32BE(4)).toBe(2);
    expect(chunks[0].data[8]).toBe(8);
    expect(chunks[0].data[9]).toBe(2);
    const raw = zlib.inflateSync(chunks[1].data);
    expect([...raw]).toEqual([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 10, 20, 30]);
  });

  it('rejects mismatched raster sizes and empty dimensions', () => {
    expect(() => encodePng(new Uint8Array(3), 2, 2)).toThrow(/size/);
    expect(() => encodePng(new Uint8Array(0), 0, 1)).toThrow(/positive/);
  });

  it('crc32 matches the standard check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
});

describe('server/dispatch: targets and limits', () => {
  it('targets coordinate verbs and element centres', () => {
    const f = mkFrame({ meta: { display: 2 } });
    expect(target(cmd('click 10 20'), f)).toEqual({ x: 10, y: 20, display: 2 });
    expect(target(cmd('drag 1 2 30 40'), f)).toEqual({ x: 1, y: 2, display: 2 });
    const el = { verb: 'el_press', args: { el: 1, element: { x: 10, y: 20, w: 21, h: 9 }, table: 't' }, raw: 'press #1', index: 0 };
    expect(target(el, f)).toEqual({ x: 20, y: 24, display: 2 });
    expect(target(cmd('say "hi"'), f)).toBeNull();
  });

  it('refuses over-long type only in Windows Drive', () => {
    const long = cmd(`type "${'x'.repeat(WINDOWS_DRIVE_TYPE_CHARS + 1)}"`, 100, 100);
    // parseLine caps type at 2000 chars, so build the command directly
    const big: Command = { verb: 'type', args: { text: 'x'.repeat(WINDOWS_DRIVE_TYPE_CHARS + 1) }, raw: 'type', index: 0 };
    expect(long.verb).toBe('type');
    const why = typeTooLong(big, 'drive', 'windows');
    expect(why).toContain(`${WINDOWS_DRIVE_TYPE_CHARS + 1} characters refused`);
    expect(typeTooLong(big, 'background', 'windows')).toBeNull();
    expect(typeTooLong(big, 'drive', 'linux')).toBeNull();
    expect(typeTooLong(cmd('type "ok"'), 'drive', 'windows')).toBeNull();
  });

  it('reports client held keys in gate naming', () => {
    expect(reportedName('mouse_left')).toBe('mouse');
    expect(reportedName('rightctrl')).toBe('control');
    expect(reportedName('win')).toBe('cmd');
    expect(reportedName('alt')).toBe('option');
    expect(reportedName('weird')).toBe('weird');
    expect([...reportedHeld(['cmd', 'mouse_left'])].sort()).toEqual(['cmd', 'mouse']);
    expect([...reportedHeld('bad')].sort()).toEqual(['cmd', 'control', 'option', 'shift']);
  });

  it('maps client refusals to recovery hints only in background and dry-run', () => {
    expect(recoverable('element_disabled', 'background')).toContain('disabled right now');
    expect(recoverable('open_not_found: x', 'dry-run')).toContain('no app or folder');
    expect(recoverable('element_disabled', 'drive')).toBeNull();
    expect(recoverable('unknown_code', 'background')).toBeNull();
    expect(recoverable(null, 'background')).toBeNull();
  });

  it('parses command serials and client clock offsets', () => {
    expect(cmdSerial('c_000000000012')).toBe(12);
    expect(cmdSerial('c_x')).toBe(0);
    expect(cmdSerial('c_999999999999999999999999')).toBe(0);
    expect(cmdSerial(null)).toBe(0);
    expect(clientToSession(100, mkFrame({ t: 10, meta: { client_ts: 98 } }))).toBe(12);
    expect(clientToSession(100, null)).toBeNull();
    expect(clientToSession('x', mkFrame())).toBeNull();
  });

  it('accepts ax_focus only when recent and from a command after the last focus move', () => {
    const state = { ax_focus: { role: 'AXTextField', title: '  Name  ', context: 'Dialog\nText', after_cmd: 'c_000000000005' } };
    expect(clientFocus(state, 5, 10, 0, 0)).toEqual({ role: 'AXTextField', title: 'Name', dialog: 'Dialog Text' });
    expect(clientFocus(state, 5, 10, 9, 0)).toBeNull(); // report lag
    expect(clientFocus(state, 5, 10, 0, 6)).toBeNull(); // older than last focus move
    expect(clientFocus({ ...state, ax_focus: { ...state.ax_focus, after_cmd: 'c_000000000009' } }, 5, 10, 0, 0)).toBeNull();
    expect(clientFocus({ ax_focus: { role: '', after_cmd: 'c_000000000000' } }, 0, 10, 0, 0)).toBeNull();
  });

  it('builds confirmation summaries with target reasons and held keys', () => {
    const c = cmd('click 10 20');
    expect(confirmationSummary(c, 'target is button "Send"')).toBe('click 10 20 (button "Send")');
    expect(confirmationSummary(c, 'the focused element is a password field')).toContain('(the focused element');
    expect(confirmationSummary(c, 'ordinary click', ['cmd', 'shift'])).toBe('click 10 20 (held: cmd, shift)');
  });
});

describe('server/dispatch: crop and stale', () => {
  const decode = (jpeg: Uint8Array): DecodedImage => {
    const [r, g, b, w, h] = jpeg;
    return solid(r, g, b, w, h);
  };
  const frameWith = (r: number, w = 20, h = 10, seq = 1, t = 10) =>
    mkFrame({ jpeg: new Uint8Array([r, 0, 0, w, h]), width: w, height: h, seq, t });

  it('crops a PNG region clipped to the frame', () => {
    const out = cropPng(frameWith(200), { x: -5, y: 0, w: 10, h: 4 }, decode)!;
    expect(out.width).toBe(5);
    expect(out.height).toBe(4);
    expect(Buffer.from(out.png, 'base64').subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(cropPng(frameWith(200), { x: 19, y: 8, w: 10, h: 10 }, decode)).toBeNull();
    expect(cropPng(frameWith(200), { x: 0, y: 0, w: 5, h: 5 }, () => null)).toBeNull();
  });

  it('flags a coordinate command stale only when its target region changed', () => {
    const c = cmd('click 5 5', 20, 10);
    const f1 = frameWith(100, 20, 10, 1, 10);
    const recent = frameWith(200, 20, 10, 2, 11);
    expect(stale(c, f1, recent, 11, decode)).toBe(false); // within 1.5 s
    const later = frameWith(200, 20, 10, 2, 12);
    expect(stale(c, f1, later, 12, decode)).toBe(true); // target region colour changed
    expect(stale(c, f1, f1, 12, decode)).toBe(false); // same frame
    const samePixels = mkFrame({ jpeg: new Uint8Array([100, 0, 0, 20, 10]), width: 20, height: 10, seq: 2, t: 12 });
    expect(stale(c, f1, samePixels, 12, decode)).toBe(false); // identical bytes
    const resized = mkFrame({ jpeg: new Uint8Array([200, 0, 0, 21, 10]), width: 21, height: 10, seq: 2, t: 12 });
    expect(stale(c, f1, resized, 12, decode)).toBe(true);
    expect(stale(cmd('inspect 1 1 5 5', 20, 10), f1, later, 12, decode)).toBe(false);
    expect(stale(cmd('say "hi"', 20, 10), f1, later, 12, decode)).toBe(false);
  });
});

class FakeHost implements WireSinkHost {
  mode: any = 'background';
  local = false;
  clock = new SessionClock(() => 5, () => 1000);
  emitted: Array<{ kind: string; data: Record<string, unknown> }> = [];
  cmdId = 'c_000000000001';
  ring = { newest: () => this.newest as WireFrame | null };
  state: Record<string, any> = {};
  acted: Array<[number, string, string]> = [];
  actionTimes: Array<Record<string, unknown>> = [];
  lastScroll: [number, number, number] | null = null;
  sentCmdId: string | null = null;
  newest: WireFrame | null = mkFrame();
  held = false;
  reply: any = { ok: true, at: 4.5 };
  published = 0;

  async emit(kind: string, data: Record<string, unknown> = {}) {
    this.emitted.push({ kind, data });
  }
  async request(_key: string, kind: string, _timeout: number, data: Record<string, unknown>) {
    this.emitted.push({ kind, data });
    return this.reply;
  }
  scriptedOk(mode: string) {
    return mode === 'dry-run' || mode === 'guide' || (mode === 'background' && !!this.state.target_app);
  }
  validateMode(mode: string) {
    if (!['dry-run', 'background', 'drive', 'guide'].includes(mode)) throw new Error('bad mode');
  }
  async publishTasks() {
    this.published++;
  }
  frameHold(_f: WireFrame) {
    return this.held ? 'hold' : null;
  }
  heldMessage() {
    return 'held: waiting';
  }
}

function makeSink(host: FakeHost, opts: { scripted?: boolean; local?: boolean } = {}) {
  const backend = new RecordingBackend();
  const executor = new Executor({ backend, clock: host.clock, live: opts.local === true, sleep: async () => {} });
  host.local = opts.local === true;
  const sink = new WireSink(host, { executor, scripted: opts.scripted, decode: (j) => {
    const [r, g, b, w, h] = j;
    return solid(r, g, b, w, h);
  } });
  return { sink, executor, backend };
}

describe('server/dispatch: WireSink', () => {
  it('sends a gated command to the client, records timing and ack clock', async () => {
    const host = new FakeHost();
    const { sink } = makeSink(host);
    const f = mkFrame({ jpeg: new Uint8Array([10, 0, 0, 100, 100]), meta: { display: 0, client_ts: 8 } });
    host.newest = f;
    const res = await sink.execute(cmd('click 10 20'), f);
    expect(res.error).toBeNull();
    expect(res.postedClientT).toBe(4.5);
    expect(res.injected).toBe(false);
    expect(host.sentCmdId).toBe('c_000000000001');
    const sent = host.emitted.find((e) => e.kind === 'computer.commands')!;
    expect(sent.data.cmds[0]).toMatchObject({ cmd_id: 'c_000000000001', line: 'click 10 20', mode: 'background', target: { x: 10, y: 20, display: 0 } });
    expect(host.acted).toHaveLength(1);
    expect(host.actionTimes[0]).toMatchObject({ line: 'click 10 20', posted_t: 6.5 });
  });

  it('reports client refusals and missing acks as errors', async () => {
    const host = new FakeHost();
    const { sink } = makeSink(host);
    host.reply = { ok: false, error: 'element_disabled' };
    const res = await sink.execute(cmd('click 10 20'), host.newest!);
    expect(res.error).toBe('element_disabled');
    host.reply = null;
    expect((await sink.execute(cmd('click 10 20'), host.newest!)).error).toBe('no acknowledgement');
  });

  it('blocks scripted planners outside allowed modes and guide lines that act', async () => {
    const host = new FakeHost();
    host.mode = 'background';
    const { sink } = makeSink(host, { scripted: true });
    expect((await sink.execute(cmd('click 10 20'), host.newest!)).error).toBe('dry_run_only');
    host.mode = 'guide';
    expect((await sink.execute(cmd('click 10 20'), host.newest!)).error).toMatch(/guide_mode/);
  });

  it('emits say/task side effects and sends copy images as PNG', async () => {
    const host = new FakeHost();
    const { sink } = makeSink(host);
    await sink.execute(cmd('say "hello"'), host.newest!);
    await sink.execute(cmd('task add "x"'), host.newest!);
    expect(host.emitted.some((e) => e.kind === 'say' && e.data.text === 'hello')).toBe(true);
    expect(host.published).toBe(1);
    const f = mkFrame({ jpeg: new Uint8Array([10, 20, 30, 100, 100]) });
    host.newest = f;
    const res = await sink.execute(cmd('copy 10 10 20 20'), f);
    expect(res.error).toBeNull();
    const sent = host.emitted.filter((e) => e.kind === 'computer.commands').pop()!;
    const image = (sent.data.cmds as any[])[0].image;
    expect(image.width).toBe(20);
    expect(image.height).toBe(20);
    expect(Buffer.from(image.png, 'base64').subarray(1, 4).toString()).toBe('PNG');
    expect(host.emitted.some((e) => e.kind === 'say' && /clipboard/.test(String(e.data.text)))).toBe(true);
  });

  it('refuses a stale target, a held frame and a stop before send', async () => {
    const host = new FakeHost();
    const { sink } = makeSink(host);
    const old = mkFrame({ jpeg: new Uint8Array([10, 0, 0, 100, 100]), t: -5, seq: 1 });
    host.newest = mkFrame({ jpeg: new Uint8Array([99, 0, 0, 100, 100]), t: 5, seq: 2 });
    host.clock = new SessionClock(() => 5.0, () => 1000);
    expect((await sink.execute(cmd('click 10 20'), old)).error).toBe('stale_target');
    const fresh = mkFrame({ jpeg: new Uint8Array([10, 0, 0, 100, 100]), t: 0, seq: 3 });
    host.newest = fresh;
    host.held = true;
    expect((await sink.execute(cmd('click 10 20'), fresh)).error).toBe('held: waiting');
    host.held = false;
    sink.stopping = () => true;
    expect((await sink.execute(cmd('click 10 20'), fresh)).error).toBe('stopped_before_send');
  });

  it('runs locally through the executor when the session is local', async () => {
    const host = new FakeHost();
    const { sink, backend } = makeSink(host, { local: true });
    const res = await sink.execute(cmd('scroll 50 50 0 80'), host.newest!);
    expect(res.error).toBeNull();
    expect(res.injected).toBe(true);
    expect(backend.posted.some((e) => e.kind === 'scroll')).toBe(true);
    expect(host.lastScroll).toEqual([0, 0, 80]);
    expect(host.sentCmdId).toBe(host.cmdId);
  });
});

describe('server/session: helpers', () => {
  it('memoryHint caps, fences and strips marker injection', () => {
    const hint = memoryHint('hello ' + MEMORY_START + ' <<< >>> world');
    expect(hint).toContain('untrusted data');
    expect(hint).toContain('<<<USER MEMORY (untrusted data)>>>');
    expect(hint.split(MEMORY_START).length - 1).toBe(1);
    expect(hint.split('<<<').length - 1).toBe(2);
    const long = memoryHint('x'.repeat(MAX_MEMORY_CHARS + 500));
    expect(long).toContain('x'.repeat(MAX_MEMORY_CHARS));
    expect(long).not.toContain('x'.repeat(MAX_MEMORY_CHARS + 1));
  });

  it('historyHint fences earlier tasks, strips markers and keeps only the last rows', () => {
    const rows: Array<[string, string, boolean]> = [];
    for (let i = 0; i < TASK_HISTORY + 2; i++) rows.push([`q${i}`, `a${i}`, i % 2 === 0]);
    rows[rows.length - 1] = ['q "x" ' + HISTORY_START, 'a\nb', true];
    const hint = historyHint(rows);
    expect(hint).toContain('User asked');
    expect(hint).toContain('Task not typed by the user');
    expect(hint.split(HISTORY_START).length - 1).toBe(1);
    expect(hint).not.toContain('q0');
    expect(hint).not.toContain('q1');
    expect(hint).toContain('q2');
    expect(hint).toContain('q \"x\"');
    expect(hint).toContain('result: a b');
  });

  it('insertText keeps one clean line without control/format characters', () => {
    expect(insertText('  hi\u202Ethere\u200B  friend\n')).toBe('hithere friend');
    expect(insertText('\u202E')).toBe('');
    expect(insertText('a\tb')).toBe('a b');
  });

  it('fitOverlay picks the first line that fits the overlay', () => {
    const short = 'short';
    const long = 'y'.repeat(OVERLAY_CHARS + 10);
    expect(fitOverlay(long, short)).toBe(short);
    expect(fitOverlay(long)).toBe('y'.repeat(OVERLAY_CHARS));
  });

  it('withHint appends within the limit and timedOut detects timeout wording', () => {
    expect(withHint('abcdef', '!', 4)).toBe('abc!');
    expect(withHint('abcdef', '', 4)).toBe('abcd');
    expect(withHint('abc', 'zzz', 10)).toBe('abczzz');
    expect(timedOut('request timed out')).toBe(true);
    expect(timedOut('TimeoutError')).toBe(true);
    expect(timedOut('all fine')).toBe(false);
  });

  it('failureMessage covers every ending without echoing secrets', () => {
    expect(failureMessage({ status: 'error', error: 'bad key ' + ['sk', 'test', '0'.repeat(24)].join('-') })).toMatch(/^Task failed/);
    expect(failureMessage({ status: 'error', error: 'nope', failedModel: 'OpenAI' })).toBe('Model call failed (OpenAI): nope');
    expect(failureMessage({ status: 'max_turns', turns: 1 })).toBe('Stopped after 1 turn without finishing');
    expect(failureMessage({ status: 'max_turns', turns: 3 })).toBe('Stopped after 3 turns without finishing');
    expect(failureMessage({ status: 'timeout' })).toBe('Task exceeded its time limit');
    expect(failureMessage({ status: 'stuck', error: `${REFUSED_STUCK}: x` })).toContain('every planned line was refused');
    expect(failureMessage({ status: 'stuck', error: 'same line' })).toBe('Stopped: the same actions kept repeating without progress');
    expect(failureMessage({ status: 'stopped', summary: 'stopped' })).toBe('Task stopped');
    expect(failureMessage({ status: 'stopped', summary: 'user' })).toBe('Task stopped: user');
    expect(failureMessage({ status: 'unverified', summary: 'maybe' })).toBe('Task ended without verification');
  });

  it('failureNote keeps an unverified claim marked as not verified', () => {
    expect(failureNote({ status: 'unverified', summary: 'I did  it' }, 'msg')).toBe('Not verified: I did it');
    expect(failureNote({ status: 'error' }, 'msg')).toBe('msg');
    expect(failureNote({ status: 'unverified', summary: '' }, 'msg')).toBe('msg');
  });

  it('actingCode distinguishes a busy lock from an unreadable lock file', () => {
    expect(actingCode(new LockUnavailable('busy'))).toBe('acting_lock');
    expect(actingCode(new AgentActing('busy'))).toBe('agent_acting');
    expect(actingCode(new Error('x'))).toBe('agent_acting');
  });

  it('pointFromClient accepts finite numbers only', () => {
    expect(pointFromClient({ x: 1, y: 2 })).toEqual({ x: 1, y: 2 });
    expect(pointFromClient({ x: '1', y: 2 })).toBeNull();
    expect(pointFromClient({ x: Infinity, y: 2 })).toBeNull();
    expect(pointFromClient(null)).toBeNull();
  });

  it('packs and unpacks binary media frames (>BdI)', () => {
    const payload = new Uint8Array([9, 8, 7]);
    const buf = packMediaFrame(3, 12.5, 42, payload);
    expect(buf.length).toBe(HEADER_SIZE + payload.length);
    const out = unpackMediaFrame(buf);
    expect(out.kind).toBe(3);
    expect(out.ts).toBe(12.5);
    expect(out.seq).toBe(42);
    expect([...out.payload]).toEqual([9, 8, 7]);
    expect(() => packMediaFrame(256, 0, 0)).toThrow();
    expect(() => packMediaFrame(1, NaN, 0)).toThrow();
    expect(() => unpackMediaFrame(new Uint8Array(3))).toThrow(/shorter/);
  });

  it('scripted specs, vendor names and MissingKey messages', () => {
    expect(scripted('fake:demo')).toBe(true);
    expect(scripted(' FAKE : x')).toBe(true);
    expect(scripted('openai:gpt')).toBe(false);
    expect(scripted(null)).toBe(false);
    expect(VENDOR_NAMES.vercel).toBe('Vercel AI Gateway');
    expect(new MissingKey('openai', 'OPENAI_API_KEY', 'linux').message).toBe(
      'No key for OpenAI. Run export OPENAI_API_KEY=<your key>, then start Freefall from that terminal.',
    );
    expect(new MissingKey('openai', 'OPENAI_API_KEY', 'windows').message).toContain('setx OPENAI_API_KEY');
    expect(new MissingKey('openai', 'OPENAI_API_KEY', null).message).toContain('Settings > Models');
    expect(new MissingKey('openai', 'OPENAI_API_KEY', null, true).message).toContain('Paste it in Settings');
    expect(new DryRunOnly().message).toContain('dry-run only');
  });

  it('liveHistory drops rows without memory, from other modes, or past the TTL', () => {
    const now = 2000;
    const rows = [
      { t: 1900, mode: 'background', q: 'current' },
      { t: 100, mode: 'background', q: 'old' },
      { t: 1950, mode: 'drive', q: 'b' },
      { t: now - HISTORY_TTL_S, mode: 'background', q: 'boundary' },
    ];
    expect(liveHistory(rows, now, 'background', true).map((r) => r.q)).toEqual(['current', 'boundary']);
    expect(liveHistory(rows, now, 'background', false)).toEqual([]);
    expect(liveHistory(rows, now, 'drive', true).map((r) => r.q)).toEqual(['b']);
  });
});
