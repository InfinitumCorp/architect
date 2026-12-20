/**
 * Frame privacy guard for one target app.
 * Ported from walidboulanouar/freefall src/freefall/privacy.py (MIT).
 *
 * In Private mode the client must send only the target app's windows at their
 * screen positions, everything else black. `litOutside` measures how much of
 * a frame is lit outside the target's rects, so a run can refuse to continue
 * when capture is not limited to the target. Frames are 8-bit grayscale pixel
 * buffers; decoding JPEG is the caller's job (the Python original used PIL).
 */

export const LIT = 24;
export const MAX_LIT_OUTSIDE = 0.02;

export interface GrayFrame { width: number; height: number; data: Uint8Array | Uint8ClampedArray }
export type Box = readonly [number, number, number, number];

function checkFrame(f: GrayFrame): void {
  if (f.data.length < f.width * f.height) throw new Error('gray frame buffer too small');
}

/** Share of lit pixels outside `box` (x0,y0,x1,y1 inclusive) in frame pixels. */
export function litOutside(f: GrayFrame, box: Box): number {
  checkFrame(f);
  const [x0, y0, x1, y1] = box;
  let lit = 0;
  let inside = 0;
  for (let y = 0; y < f.height; y++) {
    for (let x = 0; x < f.width; x++) {
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) { inside++; continue; }
      if (f.data[y * f.width + x] > LIT) lit++;
    }
  }
  return lit / Math.max(1, f.width * f.height - inside);
}

/** Box around element rects (x, y, w, h) plus margins for window chrome. */
export function boxAround(points: ReadonlyArray<Box>, marginX = 60, marginY = 80): [number, number, number, number] {
  return [
    Math.min(...points.map((p) => p[0])) - marginX,
    Math.min(...points.map((p) => p[1])) - marginY,
    Math.max(...points.map((p) => p[0] + p[2])) + marginX,
    Math.max(...points.map((p) => p[1] + p[3])) + marginY,
  ];
}

export function normalizeRects(rects: unknown): number[][] {
  if (!Array.isArray(rects)) return [];
  return rects
    .filter((r): r is number[] => Array.isArray(r) && r.length === 4 && r.every((v) => typeof v === 'number' && Number.isFinite(v)) && r[2] > 0 && r[3] > 0)
    .map((r) => r.map((v) => Math.trunc(v)));
}

/** Share of lit pixels outside the union of window rects [x,y,w,h], each grown by `pad` px for JPEG bleed. */
export function litOutsideRects(f: GrayFrame, rects: number[][], pad = 6): number {
  checkFrame(f);
  const keep = new Uint8Array(f.width * f.height).fill(1);
  for (const [x, y, w, h] of rects) {
    const xa = Math.max(0, x - pad), xb = Math.min(f.width - 1, x + w + pad);
    const ya = Math.max(0, y - pad), yb = Math.min(f.height - 1, y + h + pad);
    for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) keep[yy * f.width + xx] = 0;
  }
  let outside = 0;
  let lit = 0;
  for (let i = 0; i < keep.length; i++) {
    if (!keep[i]) continue;
    outside++;
    if (f.data[i] > LIT) lit++;
  }
  return lit / Math.max(1, outside);
}

export interface FrameLogEntry { w: number; h: number; frac: number; passed: boolean }

/**
 * Per-frame check: a frame passes only when nothing is lit outside the
 * target's window rects. Rects are kept per frame size; a frame of an unknown
 * size is held back (and `unknown` set so the session can ask AX again);
 * held frames for more than `maxHeldMs` trip the guard. A frame failing
 * against known rects trips the guard and every later frame is refused.
 * Fails closed: no rects means nothing passes.
 */
export class FrameGuard {
  bySize = new Map<string, number[][]>();
  unknown: [number, number] | null = null;
  anySize: number[][] = [];
  limit: number;
  passed = 0;
  blocked = 0;
  held = 0;
  heldSince: number | null = null;
  maxHeldMs = 2000;
  tripped: string | null = null;
  worst = 0;
  log: FrameLogEntry[] = [];
  private now: () => number;

  constructor(rects: number[][] = [], size: [number, number] | null = null, limit = 0.005, now: () => number = () => performance.now()) {
    this.limit = limit;
    this.now = now;
    if (size === null) this.anySize = normalizeRects(rects);
    else this.learn(size, rects);
  }

  heldTooLong(): boolean {
    if (!this.tripped && this.heldSince !== null && this.now() - this.heldSince > this.maxHeldMs)
      this.tripped = `frames held (unknown size) for over ${this.maxHeldMs / 1000} s`;
    return this.tripped !== null;
  }

  learn(size: readonly number[], rects: unknown): void {
    const r = normalizeRects(rects);
    if (r.length && Array.isArray(size) && size.length === 2) {
      const w = Math.trunc(size[0]), h = Math.trunc(size[1]);
      this.bySize.set(`${w}x${h}`, r);
      if (this.unknown && this.unknown[0] === size[0] && this.unknown[1] === size[1]) this.unknown = null;
    }
  }

  check(f: GrayFrame): boolean {
    if (this.tripped) { this.blocked++; return false; }
    const size: [number, number] = [f.width, f.height];
    const rects = this.bySize.get(`${f.width}x${f.height}`) ?? (this.anySize.length ? this.anySize : null);
    const frac = rects && rects.length ? litOutsideRects(f, rects) : 1;
    const ok = !!rects && rects.length > 0 && frac <= this.limit;
    if (this.log.length < 64) this.log.push({ w: f.width, h: f.height, frac: Math.round(frac * 1e4) / 1e4, passed: ok });
    const now = this.now();
    if (!rects || !rects.length) {
      this.unknown = size;
      this.held++;
      if (this.heldSince === null) this.heldSince = now;
      else if (now - this.heldSince > this.maxHeldMs)
        this.tripped = `frames held (unknown size ${f.width}x${f.height}) for over ${this.maxHeldMs / 1000} s`;
      return false;
    }
    this.heldSince = null;
    this.worst = Math.max(this.worst, frac);
    if (ok) this.passed++;
    else {
      this.blocked++;
      this.tripped = `${f.width}x${f.height} frame ${(frac * 100).toFixed(2)}% lit outside the target's windows`;
    }
    return ok;
  }
}

/** Throw when a frame shows content outside the target app's box. */
export function check(f: GrayFrame, box: Box, limit = MAX_LIT_OUTSIDE): void {
  const frac = litOutside(f, box);
  if (frac > limit) throw new Error(`frame shows content outside the target app (${(frac * 100).toFixed(1)}% lit); refusing to continue`);
}
