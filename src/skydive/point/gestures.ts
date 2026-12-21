/**
 * Dexter step rows to Freefall command lines (pure, no I/O).
 * Ported from walidboulanouar/freefall src/freefall/point/gestures.py (MIT).
 *
 * A Dexter step is a few mouse rows 33 ms apart, all aimed at one cursor
 * target: (x, y) in 0..1 of the capture, left and right button levels, and a
 * scroll level. The model picks one gesture per step (move, hold, click,
 * double click, right click, scroll up, scroll down); `classify` reads it back
 * from the rows. `Lane` turns gestures into ordinary Freefall lines (`move`,
 * `click`, `double`, `click X Y right`, `scroll`, `drag`), so they go through
 * the same safety gate, modes and client executor as any planner line.
 *
 * A hold is never sent as a raw button press. It is remembered and sent as
 * one `drag X1 Y1 X2 Y2` when Dexter lets go (or a `click` when it did not
 * move), so a run that stops mid-hold leaves no button down in the target app.
 */
import type { Rect } from './wire.js';

export const MOVE_MIN_PX = 3; // smaller moves are not worth a command
export const DRAG_MIN_PX = 4; // a hold released closer than this is a click
export const SCROLL_PX = 40; // one wheel line in Freefall's scroll grammar

export type GestureKind = 'move' | 'hold' | 'release' | 'click' | 'double' | 'right' | 'scroll';

export interface Gesture {
  kind: GestureKind;
  /** 0..1 of the capture */
  x: number;
  y: number;
  /** scroll: + up, - down (wheel lines) */
  ticks?: number;
}

export type Row = readonly [number, number, number, number, number];

/** The gesture one step's rows perform, given whether left was held before. */
export function classify(
  rows: readonly Row[],
  held: boolean,
  buttonThreshold = 0.5,
  scrollThreshold = 0.5,
  scrollGain = 1.0,
): Gesture {
  const last = rows[rows.length - 1];
  const x = last[0];
  const y = last[1];
  const left = rows.map((r) => r[2] > buttonThreshold);
  if (rows.some((r) => r[3] > buttonThreshold)) return { kind: 'right', x, y };
  const scroll = rows.filter((r) => Math.abs(r[4]) >= scrollThreshold).reduce((a, r) => a + r[4], 0) * scrollGain;
  if (scroll) {
    const ticks = Math.trunc(scroll) || (scroll > 0 ? 1 : -1);
    return { kind: 'scroll', x, y, ticks };
  }
  const before = [held, ...left.slice(0, -1)];
  const presses = left.filter((now, i) => now && !before[i]).length;
  if (presses >= 2) return { kind: 'double', x, y };
  if (left.every(Boolean)) return { kind: 'hold', x, y };
  if (held) return { kind: 'release', x, y };
  if (left[0] || presses) return { kind: 'click', x, y };
  return { kind: 'move', x, y };
}

/** 0..1 of the capture to frame pixels (same rule as Dexter's own client). */
export function toPx(x: number, y: number, capture: Rect): [number, number] {
  const px = Math.round(capture.x + Math.min(Math.max(x, 0), 1) * capture.w);
  const py = Math.round(capture.y + Math.min(Math.max(y, 0), 1) * capture.h);
  return [Math.min(px, capture.x + capture.w - 1), Math.min(py, capture.y + capture.h - 1)];
}

/** Gesture to command lines, with the hold and last-commanded-point state. */
export class Lane {
  /** last commanded point, frame px */
  cursor: [number, number] | null = null;
  holdFrom: [number, number] | null = null;
  sent: string[] = [];
  constructor(readonly capture: Rect) {}

  get held(): boolean {
    return this.holdFrom !== null;
  }

  lines(g: Gesture): string[] {
    const [x, y] = toPx(g.x, g.y, this.capture);
    const out: string[] = [];
    if (g.kind === 'hold') {
      if (this.holdFrom === null) this.holdFrom = [x, y];
    } else if (g.kind === 'release') {
      const [sx, sy] = this.holdFrom ?? [x, y];
      this.holdFrom = null;
      if (Math.abs(sx - x) + Math.abs(sy - y) < DRAG_MIN_PX) out.push(`click ${sx} ${sy}`);
      else out.push(`drag ${sx} ${sy} ${x} ${y}`);
    } else if (this.held) {
      // Any other gesture while a hold is pending: Dexter changed its mind.
      this.holdFrom = null;
    }
    if (g.kind === 'click') out.push(`click ${x} ${y}`);
    else if (g.kind === 'double') out.push(`double ${x} ${y}`);
    else if (g.kind === 'right') out.push(`click ${x} ${y} right`);
    else if (g.kind === 'scroll') out.push(`scroll ${x} ${y} 0 ${-(g.ticks ?? 0) * SCROLL_PX}`);
    else if (g.kind === 'move') {
      const last = this.cursor;
      if (last === null || Math.abs(last[0] - x) + Math.abs(last[1] - y) >= MOVE_MIN_PX) {
        out.push(`move ${x} ${y}`);
        // Only a sent move changes where the pointer really is.
        this.cursor = [x, y];
      }
    } else this.cursor = [x, y];
    this.sent.push(...out);
    return out;
  }
}

/** A double click: wait for the whole step before asking again. */
export function pressesTwice(rows: readonly Row[], threshold = 0.5): boolean {
  for (const column of [2, 3] as const) {
    const down = rows.map((r) => r[column] >= threshold);
    const before = [false, ...down.slice(0, -1)];
    let presses = 0;
    for (let i = 0; i < down.length; i++) if (down[i] && !before[i]) presses++;
    if (presses >= 2) return true;
  }
  return false;
}
