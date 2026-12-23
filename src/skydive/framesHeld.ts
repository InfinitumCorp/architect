/**
 * Frames-held gate ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT): Brain._wait_frames, _frames_held_now.
 * While the client holds screen frames no turn starts: the newest frame may be
 * stale. Resolves null when frames flow, or the reason the run gives up.
 */
import type { FrameRing } from './capture/ring.js';
import type { CaptureFrame } from './capture/types.js';

export type FramesHeld = () => [reason: string, since: number] | null;

export interface FramesHeldOpts {
  ring: FrameRing;
  now: () => number; // session seconds
  framesHeldMaxS: number;
  stopped: () => boolean;
  framesHeld?: FramesHeld;
  frameReady?: (f: CaptureFrame) => boolean;
  log?: (type: string, fields: Record<string, unknown>) => void;
  print?: (msg: string) => void;
  pollMs?: number;
}

export function framesHeldNow(o: Pick<FramesHeldOpts, 'ring' | 'framesHeld' | 'frameReady'>): boolean {
  const frame = o.ring.newest();
  return Boolean((o.framesHeld && o.framesHeld() !== null) || (o.frameReady && frame && !o.frameReady(frame)));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFrames(o: FramesHeldOpts): Promise<string | null> {
  const pollMs = o.pollMs ?? 100;
  let held = o.framesHeld ? o.framesHeld() : null;
  if (held === null) {
    const frame = o.ring.newest();
    if (!o.frameReady || !frame || o.frameReady(frame)) return null;
  }
  let [reason, since] = held ?? (['waiting for a fresh frame after capture resumed', o.now()] as [string, number]);
  o.print?.(`waiting: the app is holding screen frames (${reason})`);
  o.log?.('frames_held', { reason });
  const deadline = o.now() + o.framesHeldMaxS;
  while (o.framesHeld && (held = o.framesHeld()) !== null) {
    [reason, since] = held;
    if (o.now() >= deadline || o.stopped()) return reason;
    await sleep(pollMs);
  }
  const sinceT = since;
  const fresh = await o.ring.waitFor(
    (f) =>
      o.stopped() ||
      (!(o.framesHeld && o.framesHeld()) && (o.frameReady ? o.frameReady(f) : f.t > sinceT)),
    Math.max(2.0, deadline - o.now()),
    pollMs / 1000,
  );
  return fresh !== null && !o.stopped() ? null : reason;
}
