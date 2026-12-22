/**
 * Per-run bridge from the streaming planner to an acknowledging client:
 * target previews, stale-target checks, Windows Drive type limits, client
 * refusal recovery hints, and the wire executor sink.
 * Ported from walidboulanouar/freefall src/freefall/server/dispatch.py (MIT).
 */
import { ELEMENT_REF_VERBS, COORD_VERBS, GUIDE_VERBS, MUTATING, describeCommand, type Command } from '../commands.js';
import { cleanText } from '../elements.js';
import { normalizeKey } from '../keys.js';
import { resolvePlatform, type Platform } from '../platforms.js';
import type { CaptureFrame } from '../capture/types.js';
import { ExecResult } from '../act/executor.js';
import { encodePng } from './png.js';

export const STOPPED_BEFORE_SEND = 'stopped_before_send';
export const WINDOWS_DRIVE_TYPE_CHARS = 1_000;
export const CLIPBOARD_NOTICE = 'I copied a picture to your clipboard. It replaced what you had copied before.';
export const OPEN_KINDS = new Set(['app', 'folder', 'url', 'draft']);
export const MAX_RECOVERIES = 2;
export const FOCUS_REPORT_LAG_S = 1.2;
export const READS_ITS_FRAME = new Set(['inspect']);

export const RECOVERY_HINTS: Readonly<Record<string, string>> = {
  no_target_app:
    'no app is receiving input yet. Write open "App name" for the app you need, or click ' +
    'inside one of its windows first; system-wide shortcuts such as Spotlight do not work here.',
  open_not_found:
    'no app or folder has that name on this computer. Use the exact app name, or do the job ' +
    'in an app that is already open.',
  off_target_app:
    'this session is limited to one app, so another app or a folder cannot be opened. Do the ' +
    'task inside the shared app, or tell the user with say what you need them to share.',
  element_disabled: 'that element is disabled right now. Look at the screenshot for what must happen first.',
  off_target_element: 'that element is not in the app you are working in. Use the elements listed this turn.',
  background_focus:
    'focusing that element would bring its app to the front, which Background mode never ' +
    'does. Click it by its position, or type into it with type #N; if it really needs focus, say so with say ' +
    'and ask the user to switch to Drive mode.',
};

export type WireFrame = Pick<CaptureFrame, 'width' | 'height' | 't' | 'seq' | 'jpeg' | 'meta'>;

/** Where a coordinate/element command will act, in frame pixels. */
export function target(cmd: Command, frame: WireFrame): { x: number; y: number; display: number } | null {
  const display = typeof frame.meta?.display === 'number' ? frame.meta.display : 0;
  if (ELEMENT_REF_VERBS.has(cmd.verb)) {
    const el = cmd.args.element;
    return { x: el.x + Math.floor(el.w / 2), y: el.y + Math.floor(el.h / 2), display };
  }
  if (!COORD_VERBS.has(cmd.verb)) return null;
  const a = cmd.args;
  return { x: a.x ?? a.x1, y: a.y ?? a.y1, display };
}

/** The refusal for a Windows Drive `type` line over WINDOWS_DRIVE_TYPE_CHARS characters, else null. */
export function typeTooLong(cmd: Command, mode: string, platform: string | null): string | null {
  if (cmd.verb !== 'type' || mode !== 'drive' || resolvePlatform(platform) !== 'windows') return null;
  const n = String(cmd.args.text ?? '').length;
  if (n <= WINDOWS_DRIVE_TYPE_CHARS) return null;
  return (
    `type of ${n} characters refused: Windows Drive types at most ${WINDOWS_DRIVE_TYPE_CHARS} ` +
    'characters in one type line. Nothing was typed. Split the text into type lines of at most ' +
    `${WINDOWS_DRIVE_TYPE_CHARS} characters each.`
  );
}

/** Decoded RGB raster used by crop/stale checks. */
export interface DecodedImage {
  width: number;
  height: number;
  /** Row-major RGB8, width*height*3 bytes. */
  rgb: Uint8Array;
}
export type ImageDecoder = (jpeg: Uint8Array) => DecodedImage | null;

function cropRgb(img: DecodedImage, x: number, y: number, w: number, h: number): DecodedImage | null {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(img.width, x + w);
  const y1 = Math.min(img.height, y + h);
  const cw = x1 - x0;
  const ch = y1 - y0;
  if (cw < 2 || ch < 2) return null;
  const rgb = new Uint8Array(cw * ch * 3);
  for (let row = 0; row < ch; row++) {
    const src = ((y0 + row) * img.width + x0) * 3;
    rgb.set(img.rgb.subarray(src, src + cw * 3), row * cw * 3);
  }
  return { width: cw, height: ch, rgb };
}

/**
 * `copy X Y W H`: that region of `frame` as a base64 PNG with its size,
 * clipped to the frame, or null when nothing of it is inside.
 */
export function cropPng(
  frame: WireFrame,
  a: { x: number; y: number; w: number; h: number },
  decode: ImageDecoder,
): { png: string; width: number; height: number } | null {
  try {
    const img = decode(frame.jpeg);
    if (!img) return null;
    const crop = cropRgb(img, a.x, a.y, a.w, a.h);
    if (!crop) return null;
    return { png: encodePng(crop.rgb, crop.width, crop.height).toString('base64'), width: crop.width, height: crop.height };
  } catch {
    return null;
  }
}

/**
 * True when a coordinate line planned on `frame` no longer matches the newest
 * frame at the same target region: the screen moved under the plan.
 */
export function stale(
  cmd: Command,
  frame: WireFrame,
  latest: WireFrame | null,
  now: number,
  decode: ImageDecoder,
): boolean {
  if (ELEMENT_REF_VERBS.has(cmd.verb)) return false; // client re-reads the element itself
  if (READS_ITS_FRAME.has(cmd.verb)) return false; // posts no input
  const point = target(cmd, frame);
  if (!point || latest === null || latest === frame || now - frame.t <= 1.5) return false;
  if (
    frame.width !== latest.width ||
    frame.height !== latest.height ||
    (frame.meta?.display ?? null) !== (latest.meta?.display ?? null)
  ) {
    return true;
  }
  if (Buffer.compare(Buffer.from(frame.jpeg), Buffer.from(latest.jpeg)) === 0) return false;
  const x = point.x;
  const y = point.y;
  const u = cmd.args.x2 ?? x;
  const v = cmd.args.y2 ?? y;
  const box = {
    x: Math.min(x, u) - 8,
    y: Math.min(y, v) - 8,
    w: Math.max(x, u) + 9 - (Math.min(x, u) - 8),
    h: Math.max(y, v) + 9 - (Math.min(y, v) - 8),
  };
  const a = decode(frame.jpeg);
  const b = decode(latest.jpeg);
  if (!a || !b) return true;
  const ca = cropRgb(a, box.x, box.y, box.w, box.h);
  const cb = cropRgb(b, box.x, box.y, box.w, box.h);
  if (!ca || !cb) return ca !== cb;
  if (ca.width !== cb.width || ca.height !== cb.height) return true;
  return Buffer.compare(Buffer.from(ca.rgb), Buffer.from(cb.rgb)) !== 0;
}

const UNSIDE: Readonly<Record<string, string>> = {
  rightcmd: 'cmd',
  rightshift: 'shift',
  rightoption: 'option',
  rightcontrol: 'control',
};

/** A client's held-key name as the gate names it. */
export function reportedName(name: string): string {
  const k = name.trim().toLowerCase();
  if (k.startsWith('mouse')) return 'mouse';
  return UNSIDE[normalizeKey(k) ?? k] ?? normalizeKey(k) ?? k;
}

/** Keys the client says are down, named as the gate names them. */
export function reportedHeld(names: unknown): Set<string> {
  if (!Array.isArray(names) || !names.every((k) => typeof k === 'string')) {
    return new Set(['shift', 'control', 'option', 'cmd']);
  }
  return new Set((names as string[]).map(reportedName));
}

/** The planner hint for a client refusal it may recover from, else null. */
export function recoverable(error: unknown, mode: string): string | null {
  if (typeof error !== 'string' || (mode !== 'background' && mode !== 'dry-run')) return null;
  const code = error.split(':')[0].trim();
  return RECOVERY_HINTS[code] ?? null;
}

/** c_000000000012 -> 12; 0 for anything else (no command run yet). */
export function cmdSerial(cmdId: unknown): number {
  if (typeof cmdId === 'string' && cmdId.startsWith('c_') && /^\d+$/.test(cmdId.slice(2)) && cmdId.length <= 24) {
    return parseInt(cmdId.slice(2), 10);
  }
  return 0;
}

/** A client-clock time on the session clock, offset by the newest frame. */
export function clientToSession(at: unknown, frame: WireFrame | null): number | null {
  const clientTs = frame?.meta?.client_ts;
  if (typeof at !== 'number' || typeof clientTs !== 'number') return null;
  if (!Number.isFinite(at) || !Number.isFinite(clientTs)) return null;
  return at + (frame!.t - clientTs);
}

/** The client's focused element from a client.state `ax_focus` report, or null. */
export function clientFocus(
  state: Record<string, any>,
  serial: number,
  stateT: number,
  focusMovedT: number,
  focusMovedSerial: number,
): { role: string; title?: string; dialog?: string } | null {
  if (stateT < focusMovedT + FOCUS_REPORT_LAG_S) return null;
  const f = state.ax_focus;
  if (!f || typeof f !== 'object') return null;
  const after = cmdSerial(f.after_cmd);
  if (after < focusMovedSerial || after > serial) return null;
  const role = cleanText(f.role);
  if (!role) return null;
  const el: { role: string; title?: string; dialog?: string } = { role: role.slice(0, 64) };
  const title = cleanText(f.title);
  if (title) el.title = title;
  const context = cleanText(f.context);
  if (context) el.dialog = context;
  return el;
}

/** Confirmation summary for a gated command: raw line plus the target reason. */
export function confirmationSummary(cmd: Command, reason: string, held: Iterable<string> = []): string {
  const targetText = reason.startsWith('target is ')
    ? reason.slice('target is '.length)
    : reason.startsWith('the focused element')
      ? reason
      : '';
  const what = targetText ? `${cmd.raw} (${targetText})` : describeCommand(cmd);
  const heldList = [...held];
  return what + (heldList.length ? ' (held: ' + heldList.sort().join(', ') + ')' : '');
}

export type WireMode = 'dry-run' | 'background' | 'drive' | 'guide';

export interface WireRequest {
  (key: string, kind: string, timeoutS: number, data: Record<string, unknown>): Promise<any>;
}
export interface WireSinkHost {
  mode: WireMode;
  local: boolean;
  clock: { now(): number };
  emit(kind: string, data?: Record<string, unknown>): Promise<void> | void;
  request: WireRequest;
  cmdId: string;
  ring: { newest(): WireFrame | null };
  state: Record<string, any>;
  scriptedOk(mode: string): boolean;
  validateMode(mode: string): void;
  publishTasks(): Promise<void>;
  frameHold(frame: WireFrame): unknown;
  heldMessage(): string;
  acted: Array<[number, string, string]>;
  actionTimes: Array<Record<string, unknown>>;
  lastScroll: [number, number, number] | null;
  sentCmdId: string | null;
}

export interface WireSinkOptions {
  scripted?: boolean;
  executor: { execute(cmd: Command, frame: any): Promise<ExecResult>; held: { keys: string[] }; releaseAll(): any };
  stopping?: () => boolean;
  releasing?: () => boolean;
  decode?: ImageDecoder;
}

/** The wire executor: sends each gated command to the acknowledging client. */
export class WireSink {
  readonly scripted: boolean;
  clipboardSaid = false;
  stopping: () => boolean = () => false;
  releasing: () => boolean = () => false;
  private readonly decode: ImageDecoder;

  constructor(readonly host: WireSinkHost, private readonly opts: WireSinkOptions) {
    this.scripted = opts.scripted === true;
    this.decode = opts.decode ?? (() => null);
  }

  private result(cmd: Command, patch: Partial<ExecResult> = {}): ExecResult {
    return {
      command: cmd, events: [], postedT: null, postedClientT: null, injected: false,
      error: null, openedApp: null, openedKind: null, ...patch,
    };
  }

  async execute(cmd: Command, frame: WireFrame): Promise<ExecResult> {
    const s = this.host;
    if (this.scripted && !s.scriptedOk(s.mode)) return this.result(cmd, { error: 'dry_run_only' });
    if (s.mode === 'guide' && !GUIDE_VERBS.has(cmd.verb)) {
      return this.result(cmd, { error: 'guide_mode: Guide never acts' });
    }
    if (cmd.verb === 'say') await s.emit('say', { text: cmd.args.text });
    if (cmd.verb === 'task') await s.publishTasks();
    if (s.local) {
      s.sentCmdId = s.cmdId;
      const res = await this.opts.executor.execute(cmd, frame);
      if (cmd.verb === 'scroll' && res.error === null) {
        s.lastScroll = [s.clock.now(), cmd.args.dx, cmd.args.dy];
      }
      return res;
    }
    s.validateMode(s.mode);
    if (stale(cmd, frame, s.ring.newest(), s.clock.now(), this.decode)) {
      return this.result(cmd, { error: 'stale_target' });
    }
    if (cmd.verb === 'inspect') {
      await s.emit('ink.draw', { shape: 'rect', params: cmd.args, color: '#4285ff', ttl_ms: 1200 });
    }
    const item: Record<string, any> = {
      cmd_id: s.cmdId,
      line: cmd.raw,
      seq: frame.seq,
      frame_seq: frame.seq,
      mode: s.mode,
    };
    const point = target(cmd, frame);
    if (point) item.target = point;
    if (cmd.verb === 'copy') {
      const image = cropPng(frame, cmd.args as any, this.decode);
      if (!image) return this.result(cmd, { error: 'bad_command: nothing to copy in that region' });
      item.image = image;
    }
    if (ELEMENT_REF_VERBS.has(cmd.verb)) {
      if (cmd.args.table == null) return this.result(cmd, { error: 'no element table' });
      item.element = { table: cmd.args.table, n: cmd.args.el };
      if (cmd.args.ax_only) item.ax_only = true;
    }
    const decided = s.clock.now();
    await s.emit('computer.label.updated', { label: 'Working' });
    if (this.stopping()) return this.result(cmd, { error: STOPPED_BEFORE_SEND });
    if (cmd.verb !== 'release' && !this.releasing() && s.frameHold(frame) != null) {
      return this.result(cmd, { error: s.heldMessage() });
    }
    s.sentCmdId = s.cmdId;
    const reply = await s.request(s.cmdId, 'computer.commands', 30, { cmds: [item] });
    if (!reply || reply.ok !== true) {
      return this.result(cmd, { error: reply?.error || 'no acknowledgement' });
    }
    if (MUTATING.has(cmd.verb)) {
      const acked = s.clock.now();
      s.acted.push([acked, cmd.verb, cmd.raw]);
      s.actionTimes.push({
        line: cmd.raw,
        frame_t: frame.t,
        decided_t: decided,
        posted_t: clientToSession(reply.at, s.ring.newest()),
        acked_t: acked,
      });
    }
    if (cmd.verb === 'copy' && s.mode !== 'dry-run' && !this.clipboardSaid) {
      this.clipboardSaid = true;
      await s.emit('say', { text: CLIPBOARD_NOTICE });
    }
    if (cmd.verb === 'scroll') s.lastScroll = [s.clock.now(), cmd.args.dx, cmd.args.dy];
    const at = reply.at;
    const clientT =
      typeof at === 'number' && Number.isFinite(at) ? at : null;
    const out = this.result(cmd, { postedT: s.clock.now(), postedClientT: clientT });
    const observed = reply.observed;
    if (cmd.verb === 'open' && observed && typeof observed === 'object' && OPEN_KINDS.has(observed.open)) {
      out.openedKind = observed.open;
    }
    if (cmd.verb === 'open' && s.mode === 'drive' && observed && typeof observed === 'object') {
      const display = observed.opened_app;
      if (typeof display === 'string' && display.length <= 256 && isPrintable(display)) {
        out.openedApp = display;
      }
    }
    return out;
  }
}

function isPrintable(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}
