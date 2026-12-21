/**
 * Command -> list of OS input events. Pure, so dry-run and tests see exactly
 * what live mode would post.
 * Ported from walidboulanouar/freefall src/freefall/act/events.py (MIT).
 */
import type { Command } from '../commands.js';
import { KEY_CODES, MODIFIERS, flagsFor } from '../keys.js';
import type { Mapping } from '../mapping.js';

export type OSEventKind =
  | 'mouse_move' | 'mouse_down' | 'mouse_up' | 'mouse_drag'
  | 'key_down' | 'key_up' | 'scroll' | 'unicode' | 'sleep';

export interface OSEvent {
  kind: OSEventKind;
  x?: number | null;
  y?: number | null;
  button?: string;
  clickState?: number;
  keycode?: number | null;
  key?: string | null;
  flags?: number;
  text?: string | null;
  dx?: number;
  dy?: number;
  ms?: number;
}

/** Pixels per scroll "line" in the screenshot space the model sees. */
export const SCROLL_PX_PER_LINE = 40;
/** CGEventKeyboardSetUnicodeString handles up to 20 UTF-16 units. */
export const TYPE_CHUNK = 20;

const MODIFIER_KEYS = MODIFIERS;

export function describeEvent(ev: OSEvent, platform: NodeJS.Platform = process.platform): string {
  const flags = ev.flags ?? 0;
  if (ev.kind === 'mouse_move' || ev.kind === 'mouse_down' || ev.kind === 'mouse_up' || ev.kind === 'mouse_drag') {
    const extra = ev.kind !== 'mouse_move' ? ` ${ev.button ?? 'left'}` : '';
    const cs = (ev.kind === 'mouse_down' || ev.kind === 'mouse_up') && (ev.clickState ?? 1) > 1 ? ` n=${ev.clickState}` : '';
    const fl = flags ? ` flags=0x${flags.toString(16)}` : '';
    const where = ev.x == null || ev.y == null ? 'cursor' : `${ev.x.toFixed(1)},${ev.y.toFixed(1)}`;
    return `${ev.kind}(${where})${extra}${cs}${fl}`;
  }
  if (ev.kind === 'key_down' || ev.kind === 'key_up') {
    const fl = flags ? ` flags=0x${flags.toString(16)}` : '';
    const code = ev.keycode == null ? 'none' : `0x${ev.keycode.toString(16).padStart(2, '0')}`;
    void platform;
    return `${ev.kind}(${ev.key ?? ''}=${code})${fl}`;
  }
  if (ev.kind === 'scroll') {
    return `scroll(${(ev.x ?? 0).toFixed(1)},${(ev.y ?? 0).toFixed(1)} dx=${ev.dx ?? 0} dy=${ev.dy ?? 0})`;
  }
  if (ev.kind === 'unicode') {
    const t = ev.text ?? '';
    const shown = t.length > 40 ? JSON.stringify(t.slice(0, 40)) + '...' : JSON.stringify(t);
    return `unicode(${shown})`;
  }
  if (ev.kind === 'sleep') return `sleep(${ev.ms ?? 0}ms)`;
  return ev.kind;
}

export class HeldState {
  keys: string[] = [];
  button: string | null = null;

  get modifiers(): string[] {
    return this.keys.filter((k) => MODIFIER_KEYS.has(k));
  }
  get flags(): number {
    return flagsFor(this.modifiers);
  }
  describe(): string {
    const parts = [...this.keys];
    if (this.button) parts.push(`mouse:${this.button}`);
    return parts.length ? parts.join(', ') : 'none';
  }
}

function keycodeOf(key: string): number {
  const code = KEY_CODES[key];
  if (code === undefined) throw new Error(`unknown key '${key}'`);
  return code;
}

/** Translate one command. Mutates `held` for hold/release. */
export function planEvents(cmd: Command, mapping: Mapping | null, held: HeldState): OSEvent[] {
  const a = cmd.args;
  const f = held.flags;
  const v = cmd.verb;
  if (['move', 'click', 'double', 'scroll', 'drag'].includes(v) && mapping === null) {
    throw new Error('pointer command without a frame mapping');
  }

  if (v === 'move') {
    const [x, y] = mapping!.toGlobal(a.x, a.y);
    if (held.button) return [{ kind: 'mouse_drag', x, y, button: held.button, flags: f }];
    return [{ kind: 'mouse_move', x, y, flags: f }];
  }

  if (v === 'click' || v === 'double') {
    const [x, y] = mapping!.toGlobal(a.x, a.y);
    const button: string = a.button ?? 'left';
    const count: number = v === 'double' ? 2 : (a.count ?? 1);
    const evs: OSEvent[] = [{ kind: 'mouse_move', x, y, flags: f }];
    for (let n = 1; n <= count; n++) {
      evs.push({ kind: 'mouse_down', x, y, button, clickState: n, flags: f });
      evs.push({ kind: 'mouse_up', x, y, button, clickState: n, flags: f });
    }
    return evs;
  }

  if (v === 'drag') {
    const [x1, y1] = mapping!.toGlobal(a.x1, a.y1);
    const [x2, y2] = mapping!.toGlobal(a.x2, a.y2);
    const evs: OSEvent[] = [
      { kind: 'mouse_move', x: x1, y: y1, flags: f },
      { kind: 'mouse_down', x: x1, y: y1, flags: f },
      { kind: 'sleep', ms: 50 },
    ];
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      evs.push({
        kind: 'mouse_drag',
        x: x1 + ((x2 - x1) * i) / steps,
        y: y1 + ((y2 - y1) * i) / steps,
        flags: f,
      });
      evs.push({ kind: 'sleep', ms: 12 });
    }
    evs.push({ kind: 'mouse_up', x: x2, y: y2, flags: f });
    return evs;
  }

  if (v === 'scroll') {
    const [x, y] = mapping!.toGlobal(a.x, a.y);
    // Model gives pixel deltas in screenshot space (positive dy = content moves
    // down the page, i.e. scroll down). CGEvent line units: negative = down.
    let linesY = a.dy ? -Math.round(a.dy / SCROLL_PX_PER_LINE) : 0;
    let linesX = a.dx ? -Math.round(a.dx / SCROLL_PX_PER_LINE) : 0;
    if (a.dy && linesY === 0) linesY = a.dy > 0 ? -1 : 1;
    if (a.dx && linesX === 0) linesX = a.dx > 0 ? -1 : 1;
    return [
      { kind: 'mouse_move', x, y, flags: f },
      { kind: 'scroll', x, y, dx: linesX, dy: linesY, flags: f },
    ];
  }

  if (v === 'type') {
    const text: string = a.text;
    const evs: OSEvent[] = [];
    for (let i = 0; i < text.length; i += TYPE_CHUNK) {
      evs.push({ kind: 'unicode', text: text.slice(i, i + TYPE_CHUNK), flags: f });
    }
    return evs;
  }

  if (v === 'press') {
    const keys: string[] = a.keys;
    const mods = keys.filter((k) => MODIFIER_KEYS.has(k));
    const mains = keys.filter((k) => !MODIFIER_KEYS.has(k));
    const flags = f | flagsFor(mods);
    const evs: OSEvent[] = [];
    let acc = f;
    for (const m of mods) {
      acc |= flagsFor([m]);
      evs.push({ kind: 'key_down', keycode: keycodeOf(m), key: m, flags: acc });
    }
    for (const k of mains) {
      evs.push({ kind: 'key_down', keycode: keycodeOf(k), key: k, flags });
      evs.push({ kind: 'key_up', keycode: keycodeOf(k), key: k, flags });
    }
    for (const m of [...mods].reverse()) {
      acc = (acc & ~flagsFor([m])) | f;
      evs.push({ kind: 'key_up', keycode: keycodeOf(m), key: m, flags: acc });
    }
    return evs;
  }

  if (v === 'hold' && a.key === 'mouse') {
    if (held.button) return [];
    const button: string = a.button ?? 'left';
    held.button = button;
    return [{ kind: 'mouse_down', button, flags: f }];
  }

  if (v === 'release' && a.key === 'mouse') {
    if (!held.button) return [];
    const button = held.button;
    held.button = null;
    return [{ kind: 'mouse_up', button, flags: f }];
  }

  if (v === 'hold') {
    const k: string = a.key;
    if (held.keys.includes(k)) return [];
    held.keys.push(k);
    return [{ kind: 'key_down', keycode: keycodeOf(k), key: k, flags: held.flags }];
  }

  if (v === 'release') {
    const k: string = a.key;
    if (k === 'all') return releaseAll(held);
    if (!held.keys.includes(k)) return [];
    held.keys.splice(held.keys.indexOf(k), 1);
    return [{ kind: 'key_up', keycode: keycodeOf(k), key: k, flags: held.flags }];
  }

  if (v === 'wait') {
    return [{ kind: 'sleep', ms: a.ms }];
  }

  return []; // say, done, note, task, inspect: no OS input
}

export function releaseAll(held: HeldState): OSEvent[] {
  const evs: OSEvent[] = [];
  if (held.button) {
    evs.push({ kind: 'mouse_up', button: held.button });
    held.button = null;
  }
  while (held.keys.length) {
    const k = held.keys.pop()!;
    evs.push({ kind: 'key_up', keycode: KEY_CODES[k], key: k, flags: held.flags });
  }
  return evs;
}
