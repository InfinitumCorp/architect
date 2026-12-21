/**
 * Bounded ring buffer of timestamped frames with async waiting.
 * Ported from walidboulanouar/freefall src/freefall/capture/ring.py (MIT).
 */
import type { CaptureFrame } from './types.js';

/** How long a waiter waits for a frame's metadata (and its `captured`) after the JPEG. */
export const META_GRACE_S = 0.05;

type Waiter = () => void;

export class FrameRing {
  private readonly frames: CaptureFrame[] = [];
  private waiters = new Set<Waiter>();
  private _seq = 0;
  lastChangedT: number | null = null;
  /** Counts frames marked changed. Never ties with a clock reading taken just before. */
  changes = 0;

  constructor(readonly size = 8) {}

  push(frame: CaptureFrame, seq?: number): CaptureFrame {
    this._seq = seq === undefined ? this._seq + 1 : seq;
    frame.seq = this._seq;
    this.frames.push(frame);
    while (this.frames.length > this.size) this.frames.shift();
    if (frame.changed) {
      this.lastChangedT = frame.t;
      this.changes += 1;
    }
    this.notify();
    return frame;
  }

  /** Wake readers after a kept frame changed in place (metadata arrived after the pixels). */
  notify(): void {
    const waiters = this.waiters;
    this.waiters = new Set();
    for (const w of waiters) w();
  }

  latest(n = 1): CaptureFrame[] {
    return n > 0 ? this.frames.slice(-n) : [];
  }

  newest(): CaptureFrame | null {
    return this.frames.length ? this.frames[this.frames.length - 1] : null;
  }

  get seq(): number {
    return this._seq;
  }

  /** First kept frame marked changed with capture time > t. */
  changedAfter(t: number): CaptureFrame | null {
    for (const f of this.frames) {
      if (f.changed && f.t > t) return f;
    }
    return null;
  }

  /**
   * Wait for a matching frame. Pass poll for predicates that can change
   * without a push.
   */
  async waitFor(predicate: (f: CaptureFrame) => boolean, timeout: number, poll?: number): Promise<CaptureFrame | null> {
    const deadline = performance.now() / 1000 + timeout;
    for (;;) {
      for (const f of this.frames) {
        if (predicate(f)) return f;
      }
      const remaining = deadline - performance.now() / 1000;
      if (remaining <= 0) return null;
      if (poll !== undefined) {
        await sleep(Math.min(poll, remaining) * 1000);
        continue;
      }
      // Register under the same synchronous tick as the scan: no frame can slip between.
      await new Promise<void>((resolve) => {
        let done = false;
        const wake = (): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          this.waiters.delete(wake);
          wake();
        }, remaining * 1000);
        this.waiters.add(wake);
      });
    }
  }

  waitFirst(timeout = 5.0): Promise<CaptureFrame | null> {
    return this.waitFor(() => true, timeout);
  }

  /**
   * First frame marked changed that shows the screen after an action.
   * `t` is session time; with `clientT`, a frame whose meta carries
   * `captured` (same clock) is judged by that instead. A frame whose meta has
   * not arrived yet waits up to META_GRACE_S for `captured`.
   */
  async waitChangeAfter(t: number, timeout: number, clientT: number | null = null): Promise<CaptureFrame | null> {
    const seen = new Map<CaptureFrame, number>();
    const timers = new Map<CaptureFrame, ReturnType<typeof setTimeout>>();
    const wake = (f: CaptureFrame): void => {
      const h = timers.get(f);
      if (h !== undefined) {
        clearTimeout(h);
        timers.delete(f);
      }
      this.notify();
    };
    const shows = (f: CaptureFrame): boolean => {
      if (!(f.changed && showsAfter(f, t, clientT))) return false;
      if (clientT === null || 'captured' in f.meta || f.meta.meta_received) return true;
      const now = performance.now() / 1000;
      let end = seen.get(f);
      if (end === undefined) {
        end = now + META_GRACE_S;
        seen.set(f, end);
      }
      if (now >= end) return true;
      // waitFor wakes on a push only: wake it again when the grace ends.
      if (!timers.has(f)) {
        timers.set(f, setTimeout(() => wake(f), (end - now) * 1000));
      }
      return false;
    };
    try {
      return await this.waitFor(shows, timeout);
    } finally {
      for (const h of timers.values()) clearTimeout(h);
    }
  }
}

/** Did a frame show the screen after the action? */
export function showsAfter(f: CaptureFrame, t: number, clientT: number | null): boolean {
  const captured = f.meta.captured;
  if (clientT !== null && typeof captured === 'number' && Number.isFinite(captured)) {
    return captured > clientT;
  }
  return f.t > t;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
