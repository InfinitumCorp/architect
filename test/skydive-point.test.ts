import { describe, it, expect } from 'vitest';
import {
  wire, gestures, msgpack,
} from '../src/skydive/point/index.js';

const {
  PROTOCOL_VERSION, STATE_WIDTH, ROW_WIDTH, STEP_STATUSES, MAX_ROWS, SESSION_ID, WireError,
  rectToMap, config, view, warmup, session, instruction, obs, keepalive, decode,
} = wire;
const { MOVE_MIN_PX, DRAG_MIN_PX, SCROLL_PX, classify, toPx, Lane, pressesTwice } = gestures;
const { pack, unpack, MsgpackError } = msgpack;

const te = new TextEncoder();
const td = new TextDecoder();
const rect = { x: 0, y: 0, w: 300, h: 200 };
const serverConfig = (over: Record<string, unknown> = {}) => ({
  type: 'server_config',
  protocol_version: 106,
  control_hz: 30,
  image_schedule: { request_stride: 1, images_per_request: 1, image_stride: 2, image_on_every_capture: false },
  play: { button_threshold: 0.5, cursor_deadzone: 0.02, scroll_threshold: 0.5, scroll_gain: 1.0 },
  combine: { name: 'weighted' },
  model: 'dexter-1',
  ...over,
});
const actions = (over: Record<string, unknown> = {}) => ({
  type: 'actions',
  session_id: 'sess-1',
  rows: [[0.5, 0.5, 1, 0, 0], [0.5, 0.5, 0, 0, 0]],
  first_frame_id: 10,
  read_frame_id: 4,
  inference_ms: 12.5,
  step_status: 'complete',
  ...over,
});

describe('msgpack codec', () => {
  it('round-trips all wire types', () => {
    const value = {
      a: 1, b: -1, c: 200, d: 70000, e: 5_000_000_000, f: -200, g: -70000, h: -5_000_000_000,
      s: 'hello', bin: new Uint8Array([1, 2, 3]), t: true, f2: false, n: null,
      arr: [1, 'two', [3]], map: { x: 1.5, y: -0.25 }, long: 'x'.repeat(300),
    };
    const back = unpack(pack(value)) as any;
    expect(back.a).toBe(1);
    expect(back.b).toBe(-1);
    expect(back.c).toBe(200);
    expect(back.d).toBe(70000);
    expect(back.e).toBe(5_000_000_000);
    expect(back.f).toBe(-200);
    expect(back.g).toBe(-70000);
    expect(back.h).toBe(-5_000_000_000);
    expect(back.s).toBe('hello');
    expect([...back.bin]).toEqual([1, 2, 3]);
    expect(back.t).toBe(true);
    expect(back.f2).toBe(false);
    expect(back.n).toBeNull();
    expect(back.arr).toEqual([1, 'two', [3]]);
    expect(back.map).toEqual({ x: 1.5, y: -0.25 });
    expect(back.long).toBe('x'.repeat(300));
    expect(unpack(pack(3.25))).toBe(3.25);
    expect(unpack(pack(-17))).toBe(-17);
  });
  it('decodes non-string keys and rejects trailing bytes, truncation and bad tags', () => {
    // map with an integer key: 0x81 0x01 0x02
    expect(() => unpack(new Uint8Array([0x81, 0x01, 0x02]))).toThrow(MsgpackError);
    expect(() => unpack(new Uint8Array([0x01, 0x02]))).toThrow(/trailing/);
    expect(() => unpack(new Uint8Array([0x92, 0x01]))).toThrow(/truncated/);
    expect(() => unpack(new Uint8Array([0xc1]))).toThrow(/unsupported/);
    expect(() => unpack(new Uint8Array([0x91, 0xc1]))).toThrow(MsgpackError);
    // duplicate key: {"a":1,"a":2}
    expect(() => unpack(new Uint8Array([0x82, 0xa1, 0x61, 0x01, 0xa1, 0x61, 0x02]))).toThrow(/duplicate/);
    expect(() => unpack(new Uint8Array([0xa1, 0xff]))).toThrow(/invalid utf-8/);
  });
  it('encodes maps deterministically for the wire', () => {
    const p = pack({ type: 'keepalive' });
    expect(unpack(p)).toEqual({ type: 'keepalive' });
    expect(unpack(pack('hi'))).toBe('hi');
    expect([...pack('hi')]).toEqual([0xa2, 0x68, 0x69]);
    expect([...pack({ type: 'keepalive' })]).toEqual([0x81, 0xa4, 0x74, 0x79, 0x70, 0x65, 0xa9, 0x6b, 0x65, 0x65, 0x70, 0x61, 0x6c, 0x69, 0x76, 0x65]);
  });
});

describe('dexter wire encode', () => {
  it('builds the client messages', () => {
    expect(unpack(config('1.2.3'))).toEqual({
      type: 'config', protocol_version: PROTOCOL_VERSION, package_version: '1.2.3', platform: 'macos', features: [],
    });
    expect(unpack(view(rect, { x: 1, y: 2, w: 30, h: 40 }))).toEqual({
      type: 'view', display: rectToMap(rect), wanted: { x: 1, y: 2, w: 30, h: 40 },
    });
    expect(unpack(warmup(new Uint8Array([9, 8])))).toEqual({ type: 'warmup', frame: new Uint8Array([9, 8]) });
    expect(unpack(session('session_begin', 'abc_1'))).toEqual({ type: 'session_begin', session_id: 'abc_1' });
    expect(unpack(session('session_end', 'abc_1'))).toEqual({ type: 'session_end', session_id: 'abc_1' });
    expect(unpack(instruction('abc', 'click it', 7))).toEqual({ type: 'instruction', session_id: 'abc', text: 'click it', frame_id: 7 });
    expect(unpack(obs('abc', new Uint8Array([1]), [0.1, 0.2, 1, 0, 0], 3, 4.5, true))).toEqual({
      type: 'obs', session_id: 'abc', frame: new Uint8Array([1]), state: [0.1, 0.2, 1, 0, 0], frame_id: 3, t: 4.5, request: true,
    });
    expect(unpack(keepalive())).toEqual({ type: 'keepalive' });
    expect(STATE_WIDTH).toBe(5);
    expect(ROW_WIDTH).toBe(5);
    expect(MAX_ROWS).toBe(64);
  });
  it('rejects bad session messages, blank instructions and wrong state width', () => {
    expect(() => session('session_begin', 'bad id!')).toThrow(/bad session message/);
    expect(() => session('other', 'abc')).toThrow(/bad session message/);
    expect(() => session('session_begin', 'x'.repeat(65))).toThrow(/bad session message/);
    expect(SESSION_ID.test('A-b_9')).toBe(true);
    expect(() => instruction('abc', '   ', 1)).toThrow(/blank/);
    expect(() => obs('abc', new Uint8Array(), [0, 0, 0, 0], 1, 0, false)).toThrow(/state needs 5/);
  });
});

describe('dexter wire decode', () => {
  it('decodes server_config with all fields', () => {
    const d = decode(pack(serverConfig()));
    expect(d.type).toBe('server_config');
    if (d.type !== 'server_config') return;
    expect(d.value).toEqual({
      controlHz: 30, requestStride: 1, imagesPerRequest: 1, imageStride: 2, imageOnEveryCapture: false,
      buttonThreshold: 0.5, cursorDeadzone: 0.02, scrollThreshold: 0.5, scrollGain: 1.0, combine: 'weighted', model: 'dexter-1',
    });
    const noModel = decode(pack(serverConfig({ model: 5 })));
    if (noModel.type === 'server_config') expect(noModel.value.model).toBeNull();
  });
  it('decodes view_set, view_refused (truncated), warmup_done, session, obs_ack, keepalive', () => {
    expect(decode(pack({ type: 'view_set', capture: { x: 1, y: 2, w: 30, h: 40 } }))).toEqual({
      type: 'view_set', value: { x: 1, y: 2, w: 30, h: 40 },
    });
    expect(decode(pack({ type: 'view_refused', reason: 'r'.repeat(400) }))).toEqual({ type: 'view_refused', value: 'r'.repeat(300) });
    expect(decode(pack({ type: 'warmup_done' }))).toEqual({ type: 'warmup_done', value: null });
    expect(decode(pack({ type: 'keepalive' }))).toEqual({ type: 'keepalive', value: null });
    expect(decode(pack({ type: 'session_ready', session_id: 's-1' }))).toEqual({ type: 'session_ready', value: 's-1' });
    expect(decode(pack({ type: 'session_ended', session_id: 's-1' }))).toEqual({ type: 'session_ended', value: 's-1' });
    expect(decode(pack({ type: 'obs_ack', session_id: 's-1', frame_id: 12 }))).toEqual({ type: 'obs_ack', value: ['s-1', 12] });
  });
  it('decodes actions rows and validates frame ids and step_status', () => {
    const d = decode(pack(actions()));
    expect(d.type).toBe('actions');
    if (d.type !== 'actions') return;
    expect(d.value).toEqual({
      sessionId: 'sess-1', rows: [[0.5, 0.5, 1, 0, 0], [0.5, 0.5, 0, 0, 0]], firstFrameId: 10, readFrameId: 4, inferenceMs: 12.5, stepStatus: 'complete',
    });
    const none = decode(pack(actions({ step_status: undefined })));
    if (none.type === 'actions') expect(none.value.stepStatus).toBeNull();
    for (const st of STEP_STATUSES) {
      const ok = decode(pack(actions({ step_status: st })));
      if (ok.type === 'actions') expect(ok.value.stepStatus).toBe(st);
    }
    const bad: [Record<string, unknown>, RegExp][] = [
      [actions({ step_status: 'maybe' }), /unknown step_status/],
      [actions({ step_status: ['x'] }), /unknown step_status/],
      [actions({ first_frame_id: 4, read_frame_id: 4 }), /first_frame_id/],
      [actions({ rows: [] }), /1 to 64 rows/],
      [actions({ rows: new Array(65).fill([0, 0, 0, 0, 0]) }), /1 to 64 rows/],
      [actions({ rows: [[0, 0, 0, 0]] }), /5 values/],
      [actions({ rows: [[0, 0, 0, 0, true]] }), /wrong type/],
      [actions({ rows: [[0, 0, 0, 0, 'x']] }), /wrong type/],
      [actions({ rows: [[0, 0, 0, 0, Infinity]] }), /wrong type/],
      [actions({ session_id: 'bad id' }), /bad session id/],
      [actions({ first_frame_id: 1.5 }), /wrong type/],
      [actions({ inference_ms: 'fast' }), /wrong type/],
      [actions({ first_frame_id: 2 ** 60 }), /out of range/],
    ];
    for (const [msg, re] of bad) expect(() => decode(pack(msg)), JSON.stringify(msg)).toThrow(re);
  });
  it('rejects wrong protocol, missing and wrong-typed fields', () => {
    const cases: [unknown, RegExp][] = [
      [serverConfig({ protocol_version: 105 }), /protocol 105/],
      [serverConfig({ protocol_version: true }), /protocol true/],
      [serverConfig({ control_hz: 0 }), /out of range/],
      [serverConfig({ control_hz: 241 }), /out of range/],
      [serverConfig({ control_hz: 30.5 }), /wrong type/],
      [serverConfig({ image_schedule: { request_stride: 1, images_per_request: 1, image_stride: 2 } }), /missing field/],
      [serverConfig({ play: { button_threshold: 'x', cursor_deadzone: 0, scroll_threshold: 0, scroll_gain: 0 } }), /wrong type/],
      [serverConfig({ combine: {} }), /missing field/],
      [serverConfig({ type: undefined }), /missing field 'type'/],
      [{ type: 'view_set', capture: { x: 0, y: 0, w: 0, h: 10 } }, /positive size/],
      [{ type: 'view_set' }, /missing field/],
      [{ type: 'session_ready', session_id: 'bad id!' }, /bad session id/],
      [{ type: 'obs_ack', session_id: 's', frame_id: 'x' }, /wrong type/],
      [{ type: 'mystery' }, /unexpected message/],
      [{ type: 7 }, /wrong type/],
      ['not a map', /missing field 'type'/],
      [[1, 2], /missing field 'type'/],
    ];
    for (const [msg, re] of cases) expect(() => decode(pack(msg)), JSON.stringify(msg)).toThrow(re);
    expect(() => decode(new Uint8Array([1, 2, 3]))).toThrow(WireError);
    expect(() => decode('text')).toThrow(/binary message/);
    expect(() => decode({ type: 'keepalive' })).toThrow(/binary message/);
  });
});

describe('dexter gestures and lane', () => {
  const row = (x: number, y: number, l = 0, r = 0, s = 0): [number, number, number, number, number] => [x, y, l, r, s];
  it('classifies each gesture from rows', () => {
    expect(classify([row(0.1, 0.2)], false)).toEqual({ kind: 'move', x: 0.1, y: 0.2 });
    expect(classify([row(0.1, 0.2, 1)], false).kind).toBe('hold');
    expect(classify([row(0.1, 0.2, 1), row(0.1, 0.2, 0)], false).kind).toBe('click');
    expect(classify([row(0.1, 0.2, 1), row(0.1, 0.2, 1)], false).kind).toBe('hold');
    expect(classify([row(0.1, 0.2, 1), row(0.1, 0.2, 1)], true).kind).toBe('hold');
    expect(classify([row(0.1, 0.2, 1), row(0.1, 0.2, 0)], true).kind).toBe('release');
    expect(classify([row(0.1, 0.2, 1), row(0.1, 0.2, 0), row(0.1, 0.2, 1)], false).kind).toBe('double');
    expect(classify([row(0.1, 0.2, 0, 1)], false).kind).toBe('right');
    expect(classify([row(0.1, 0.2, 0, 0, 1)], false)).toEqual({ kind: 'scroll', x: 0.1, y: 0.2, ticks: 1 });
    expect(classify([row(0.1, 0.2, 0, 0, -0.4)], false).kind).toBe('move'); // below threshold
    expect(classify([row(0.1, 0.2, 0, 0, -0.6)], false)).toEqual({ kind: 'scroll', x: 0.1, y: 0.2, ticks: -1 });
    expect(classify([row(0.1, 0.2, 0, 0, -1.4), row(0.1, 0.2, 0, 0, -1.4)], false, 0.5, 0.5, 1.0).ticks).toBe(-2);
    expect(classify([row(0.1, 0.2, 0, 0, 0.5), row(0.1, 0.2, 0, 0, 0.5)], false, 0.5, 0.5, 0.6).ticks).toBe(1);
  });
  it('detects double presses on both buttons', () => {
    expect(pressesTwice([row(0, 0, 1), row(0, 0, 0), row(0, 0, 1)])).toBe(true);
    expect(pressesTwice([row(0, 0, 0, 1), row(0, 0, 0, 0), row(0, 0, 0, 1)])).toBe(true);
    expect(pressesTwice([row(0, 0, 1), row(0, 0, 1)])).toBe(false);
    expect(pressesTwice([row(0, 0, 1), row(0, 0, 0), row(0, 0, 1)], 1.5)).toBe(false);
  });
  it('converts normalized coordinates to frame pixels, clamped and inside the capture', () => {
    expect(toPx(0.5, 0.5, rect)).toEqual([150, 100]);
    expect(toPx(-1, 2, rect)).toEqual([0, 199]);
    expect(toPx(1, 1, rect)).toEqual([299, 199]);
    expect(toPx(0.9999, 0.9999, rect)).toEqual([299, 199]);
    expect(toPx(0.5, 0.5, { x: 10, y: 20, w: 100, h: 100 })).toEqual([60, 70]);
  });
  it('accumulates small moves instead of losing them', () => {
    const lane = new Lane(rect);
    const sent: string[] = [];
    for (let i = 0; i < 11; i++) sent.push(...lane.lines({ kind: 'move', x: (i * 2) / 300, y: 0.5 }));
    expect(sent).toEqual(['move 0 100', 'move 4 100', 'move 8 100', 'move 12 100', 'move 16 100', 'move 20 100']);
    expect(lane.cursor).toEqual([20, 100]);
    expect(lane.sent).toEqual(sent);
    expect(MOVE_MIN_PX).toBe(3);
  });
  it('drops jitter around the last sent point', () => {
    const lane = new Lane(rect);
    expect(lane.lines({ kind: 'move', x: 0.5, y: 0.5 })).toEqual(['move 150 100']);
    expect(lane.lines({ kind: 'move', x: 0.5033, y: 0.5 })).toEqual([]);
    expect(lane.lines({ kind: 'move', x: 0.5, y: 0.5 })).toEqual([]);
    expect(lane.cursor).toEqual([150, 100]);
  });
  it('emits click/double/right/scroll lines and never presses a raw hold', () => {
    const lane = new Lane(rect);
    expect(lane.lines({ kind: 'click', x: 0.5, y: 0.5 })).toEqual(['click 150 100']);
    expect(lane.lines({ kind: 'double', x: 0.5, y: 0.5 })).toEqual(['double 150 100']);
    expect(lane.lines({ kind: 'right', x: 0.5, y: 0.5 })).toEqual(['click 150 100 right']);
    expect(lane.lines({ kind: 'scroll', x: 0.5, y: 0.5, ticks: 2 })).toEqual(['scroll 150 100 0 -80']);
    expect(lane.lines({ kind: 'scroll', x: 0.5, y: 0.5, ticks: -1 })).toEqual(['scroll 150 100 0 40']);
    expect(SCROLL_PX).toBe(40);
    expect(lane.lines({ kind: 'hold', x: 0.1, y: 0.1 })).toEqual([]);
    expect(lane.held).toBe(true);
    expect(lane.holdFrom).toEqual([30, 20]);
    // a different gesture while holding drops the hold and does the gesture
    expect(lane.lines({ kind: 'click', x: 0.5, y: 0.5 })).toEqual(['click 150 100']);
    expect(lane.held).toBe(false);
  });
  it('turns a hold release into drag, or click when it did not move', () => {
    const lane = new Lane(rect);
    lane.lines({ kind: 'hold', x: 0.1, y: 0.1 });
    expect(lane.lines({ kind: 'release', x: 0.5, y: 0.5 })).toEqual(['drag 30 20 150 100']);
    expect(lane.held).toBe(false);
    lane.lines({ kind: 'hold', x: 0.1, y: 0.1 });
    expect(lane.lines({ kind: 'release', x: 0.105, y: 0.1 })).toEqual(['click 30 20']);
    expect(DRAG_MIN_PX).toBe(4);
    // release with no recorded hold is a click at the release point
    const l2 = new Lane(rect);
    expect(l2.lines({ kind: 'release', x: 0.5, y: 0.5 })).toEqual(['click 150 100']);
  });
});
