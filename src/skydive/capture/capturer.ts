/**
 * Continuous change-gated capture loop.
 * Ported from walidboulanouar/freefall src/freefall/capture/capturer.py (MIT).
 */
import { ChangeGate, encodeJpegImage } from './gate.js';
import { FrameRing } from './ring.js';
import type { CaptureBackend, CaptureFrame, DisplayGeometry } from './types.js';
import { makeFrame } from './types.js';
import type { RasterImage } from './jpeg.js';

export interface SessionClockLike {
  now(): number;
}

export interface CapturerOptions {
  fps?: number;
  maxEdge?: number;
  jpegQuality?: number;
  gate?: ChangeGate;
  ring?: FrameRing;
  onFrame?: (frame: CaptureFrame) => void;
  onCaptureLost?: () => void;
  /** Injectable timing for tests (monotonic ms). */
  nowMs?: () => number;
}

export interface CapturerStats {
  grabs: number;
  kept: number;
  errors: number;
  grabMs: number;
  encodeMs: number;
}

export class Capturer {
  readonly ring: FrameRing;
  readonly gate: ChangeGate;
  readonly fps: number;
  readonly maxEdge: number;
  readonly jpegQuality: number;
  readonly stats: CapturerStats = { grabs: 0, kept: 0, errors: 0, grabMs: 0, encodeMs: 0 };
  lastError: string | null = null;
  private stopped = false;
  private running: Promise<void> | null = null;
  private readonly nowMs: () => number;

  constructor(
    readonly backend: CaptureBackend,
    readonly display: DisplayGeometry,
    readonly clock: SessionClockLike,
    options: CapturerOptions = {},
  ) {
    this.ring = options.ring ?? new FrameRing();
    this.fps = options.fps ?? 4.0;
    this.maxEdge = options.maxEdge ?? 1280;
    this.jpegQuality = options.jpegQuality ?? 70;
    this.gate = options.gate ?? new ChangeGate();
    this.onFrame = options.onFrame;
    this.onCaptureLost = options.onCaptureLost;
    this.nowMs = options.nowMs ?? (() => performance.now());
  }
  private readonly onFrame?: (frame: CaptureFrame) => void;
  private readonly onCaptureLost?: () => void;

  async captureOnce(): Promise<CaptureFrame | null> {
    const t = this.clock.now();
    const t0 = this.nowMs();
    const img: RasterImage = await this.backend.grab(this.display, this.maxEdge);
    const t1 = this.nowMs();
    this.stats.grabs += 1;
    this.stats.grabMs = round1(t1 - t0);
    const { keep, changed, score } = this.gate.check(img, t);
    if (!keep) {
      // The screen still matches the newest kept frame: record that so the
      // observation clock measures real staleness, not gate hold time.
      const newest = this.ring.newest();
      if (newest !== null) newest.meta.verified_t = t;
      return null;
    }
    const jpeg = encodeJpegImage(img, this.jpegQuality);
    this.stats.encodeMs = round1(this.nowMs() - t1);
    this.stats.kept += 1;
    const frame = makeFrame({
      jpeg,
      width: img.width,
      height: img.height,
      t,
      display: this.display,
      changed,
      diff: round2(score),
      meta: { grab_ms: this.stats.grabMs, encode_ms: this.stats.encodeMs, backend: this.backend.name },
    });
    this.ring.push(frame);
    this.onFrame?.(frame);
    return frame;
  }

  private async run(): Promise<void> {
    const period = 1000 / Math.max(this.fps, 0.1);
    while (!this.stopped) {
      const start = this.nowMs();
      try {
        await this.captureOnce();
      } catch (exc) {
        this.stats.errors += 1;
        this.lastError = exc instanceof Error ? exc.message : String(exc);
        // Before the first frame there is no stale observation to act on.
        if (this.onCaptureLost && !this.stopped && this.ring.newest() !== null) {
          this.onCaptureLost();
          break;
        }
      }
      const elapsed = this.nowMs() - start;
      const wait = Math.max(0, period - elapsed);
      if (wait > 0 && !this.stopped) await sleep(wait);
    }
  }

  start(): this {
    if (this.running === null) this.running = this.run();
    return this;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.running) {
      await Promise.race([this.running, sleep(2000)]);
      this.running = null;
    }
  }
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
