/**
 * dexter-server wire format (protocol 106): msgpack maps over one WebSocket.
 * Ported from walidboulanouar/freefall src/freefall/point/wire.py (MIT).
 *
 * Client to server: config, view, warmup, session_begin, instruction, obs,
 * session_end, keepalive. Server to client: server_config, view_set,
 * view_refused, warmup_done, session_ready, obs_ack, actions, session_ended.
 * Every map carries "type". Decoding is strict: anything malformed raises
 * WireError, so a bad or hostile server cannot inject odd values.
 */
import { MsgpackError, pack as mpPack, unpack as mpUnpack } from './msgpack.js';

export const PROTOCOL_VERSION = 106;
export const STATE_WIDTH = 5;
export const ROW_WIDTH = 5; // x, y (0..1 of the capture), left, right, scroll
export const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const STEP_STATUSES: ReadonlySet<string> = new Set(['none', 'complete', 'impossible']);
export const MAX_ROWS = 64;

/** The server sent something this client does not accept. */
export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireError';
  }
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const rectToMap = (r: Rect): Record<string, number> => ({ x: r.x, y: r.y, w: r.w, h: r.h });

export interface ServerConfig {
  controlHz: number;
  requestStride: number;
  imagesPerRequest: number;
  imageStride: number;
  imageOnEveryCapture: boolean;
  buttonThreshold: number;
  cursorDeadzone: number;
  scrollThreshold: number;
  scrollGain: number;
  combine: string;
  model: string | null;
}

export interface Actions {
  sessionId: string;
  rows: [number, number, number, number, number][];
  firstFrameId: number;
  readFrameId: number;
  inferenceMs: number;
  stepStatus: string | null;
}

export type Decoded =
  | { type: 'server_config'; value: ServerConfig }
  | { type: 'view_set'; value: Rect }
  | { type: 'view_refused'; value: string }
  | { type: 'warmup_done'; value: null }
  | { type: 'keepalive'; value: null }
  | { type: 'session_ready'; value: string }
  | { type: 'session_ended'; value: string }
  | { type: 'obs_ack'; value: [string, number] }
  | { type: 'actions'; value: Actions };

// ------------------------------------------------------------------- encode
function pack(kind: string, fields: Record<string, unknown> = {}): Uint8Array {
  return mpPack({ type: kind, ...fields });
}

export function config(packageVersion: string): Uint8Array {
  return pack('config', { protocol_version: PROTOCOL_VERSION, package_version: packageVersion, platform: 'macos', features: [] });
}

export function view(display: Rect, wanted: Rect): Uint8Array {
  return pack('view', { display: rectToMap(display), wanted: rectToMap(wanted) });
}

export function warmup(jpeg: Uint8Array): Uint8Array {
  return pack('warmup', { frame: jpeg });
}

export function session(kind: string, sessionId: string): Uint8Array {
  if ((kind !== 'session_begin' && kind !== 'session_end') || !SESSION_ID.test(sessionId)) {
    throw new Error('bad session message');
  }
  return pack(kind, { session_id: sessionId });
}

export function instruction(sessionId: string, text: string, frameId: number): Uint8Array {
  if (!text.trim()) throw new Error('blank instruction');
  return pack('instruction', { session_id: sessionId, text, frame_id: frameId });
}

export function obs(sessionId: string, jpeg: Uint8Array, state: readonly number[], frameId: number, t: number, request: boolean): Uint8Array {
  if (state.length !== STATE_WIDTH) throw new Error('state needs 5 values');
  return pack('obs', {
    session_id: sessionId,
    frame: jpeg,
    state: state.map((v) => Number(v)),
    frame_id: frameId,
    t: Number(t),
    request: Boolean(request),
  });
}

export function keepalive(): Uint8Array {
  return pack('keepalive');
}

// ------------------------------------------------------------------- decode
function isMap(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Uint8Array);
}

function field(raw: unknown, name: string, kind: 'string' | 'int' | 'bool' | 'number' | 'map' | 'list'): any {
  if (!isMap(raw) || !(name in raw)) throw new WireError(`missing field '${name}'`);
  const value = raw[name];
  if (kind === 'int') {
    if (typeof value !== 'number' || !Number.isInteger(value)) throw new WireError(`field '${name}' has the wrong type`);
  } else if (kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new WireError(`field '${name}' has the wrong type`);
  } else if (kind === 'string') {
    if (typeof value !== 'string') throw new WireError(`field '${name}' has the wrong type`);
  } else if (kind === 'bool') {
    if (typeof value !== 'boolean') throw new WireError(`field '${name}' has the wrong type`);
  } else if (kind === 'map') {
    if (!isMap(value)) throw new WireError(`field '${name}' has the wrong type`);
  } else if (!Array.isArray(value)) {
    throw new WireError(`field '${name}' has the wrong type`);
  }
  return value;
}

function int(raw: unknown, name: string, low = -(2 ** 53), high = 2 ** 53): number {
  const value = field(raw, name, 'int');
  if (value < low || value > high) throw new WireError(`field '${name}' out of range`);
  return value;
}

function num(raw: unknown, name: string): number {
  return field(raw, name, 'number');
}

function rect(raw: unknown): Rect {
  const r: Rect = {
    x: int(raw, 'x', -(2 ** 20), 2 ** 20),
    y: int(raw, 'y', -(2 ** 20), 2 ** 20),
    w: int(raw, 'w', -(2 ** 20), 2 ** 20),
    h: int(raw, 'h', -(2 ** 20), 2 ** 20),
  };
  if (r.w < 1 || r.h < 1) throw new WireError('rect needs a positive size');
  return r;
}

function sessionId(raw: unknown): string {
  const sid = field(raw, 'session_id', 'string');
  if (!SESSION_ID.test(sid)) throw new WireError('bad session id');
  return sid;
}

/** Decode one server message. Throws WireError on anything malformed. */
export function decode(data: unknown): Decoded {
  if (!(data instanceof Uint8Array)) throw new WireError('expected a binary message');
  let raw: unknown;
  try {
    raw = mpUnpack(data);
  } catch (e) {
    if (e instanceof MsgpackError) throw new WireError('not msgpack');
    throw new WireError('not msgpack');
  }
  const kind = field(raw, 'type', 'string');
  const m = raw as Record<string, unknown>;
  if (kind === 'server_config') {
    if (m.protocol_version !== PROTOCOL_VERSION) {
      throw new WireError(`server speaks protocol ${JSON.stringify(m.protocol_version)}, this client ${PROTOCOL_VERSION}`);
    }
    const sched = field(raw, 'image_schedule', 'map');
    const play = field(raw, 'play', 'map');
    const combine = field(raw, 'combine', 'map');
    return {
      type: 'server_config',
      value: {
        controlHz: int(raw, 'control_hz', 1, 240),
        requestStride: int(sched, 'request_stride', 1, 1000),
        imagesPerRequest: int(sched, 'images_per_request', 1, 1000),
        imageStride: int(sched, 'image_stride', 1, 1000),
        imageOnEveryCapture: field(sched, 'image_on_every_capture', 'bool'),
        buttonThreshold: num(play, 'button_threshold'),
        cursorDeadzone: num(play, 'cursor_deadzone'),
        scrollThreshold: num(play, 'scroll_threshold'),
        scrollGain: num(play, 'scroll_gain'),
        combine: field(combine, 'name', 'string'),
        model: typeof m.model === 'string' ? m.model : null,
      },
    };
  }
  if (kind === 'view_set') return { type: 'view_set', value: rect(field(raw, 'capture', 'map')) };
  if (kind === 'view_refused') return { type: 'view_refused', value: field(raw, 'reason', 'string').slice(0, 300) };
  if (kind === 'warmup_done' || kind === 'keepalive') return { type: kind, value: null };
  if (kind === 'session_ready' || kind === 'session_ended') return { type: kind, value: sessionId(raw) };
  if (kind === 'obs_ack') return { type: 'obs_ack', value: [sessionId(raw), int(raw, 'frame_id')] };
  if (kind === 'actions') {
    const rows = field(raw, 'rows', 'list');
    if (rows.length < 1 || rows.length > MAX_ROWS) throw new WireError('actions need 1 to 64 rows');
    const parsed: [number, number, number, number, number][] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== ROW_WIDTH) throw new WireError('an action row needs 5 values');
      const vals = row.map((v) => num({ v }, 'v')) as [number, number, number, number, number];
      parsed.push(vals);
    }
    const status = m.step_status;
    if (status !== undefined && status !== null) {
      if (typeof status !== 'string' || !STEP_STATUSES.has(status)) {
        throw new WireError(`unknown step_status ${JSON.stringify(status)}`);
      }
    }
    const out: Actions = {
      sessionId: sessionId(raw),
      rows: parsed,
      firstFrameId: int(raw, 'first_frame_id'),
      readFrameId: int(raw, 'read_frame_id'),
      inferenceMs: num(raw, 'inference_ms'),
      stepStatus: (status as string | null | undefined) ?? null,
    };
    if (out.firstFrameId <= out.readFrameId) throw new WireError('first_frame_id must be after read_frame_id');
    return { type: 'actions', value: out };
  }
  throw new WireError(`unexpected message '${kind}'`);
}
