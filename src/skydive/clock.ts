/**
 * Monotonic session clock and the six per-action clocks.
 * Ported from walidboulanouar/freefall src/freefall/clock.py (MIT).
 *
 * The six clocks for one action (all milliseconds):
 *   observation   frame captured -> request sent
 *   transport     request sent -> response headers received
 *   inference     response headers -> first token of this command's line
 *   dispatch      line complete -> OS event posted (or mapped, in dry-run)
 *   app_response  event posted -> first changed frame after it
 *   feedback      that changed frame -> next planner request that includes it
 * `line_ms` (first token of the line -> newline) is also recorded.
 */

export const CLOCKS = ['observation', 'transport', 'inference', 'dispatch', 'app_response', 'feedback'] as const;
export type ClockName = (typeof CLOCKS)[number];

export type ClockValues = Record<ClockName | 'line' | 'total', number | null>;

/** Seconds since session start on the monotonic clock. */
export class SessionClock {
  private readonly t0Mono: number;
  private readonly t0Wall: number;
  constructor(private readonly mono: () => number = () => performance.now() / 1000, private readonly wallNow: () => number = () => Date.now() / 1000) {
    this.t0Mono = mono();
    this.t0Wall = wallNow();
  }
  now(): number {
    return this.mono() - this.t0Mono;
  }
  fromMono(mono: number): number {
    return mono - this.t0Mono;
  }
  wall(t: number): number {
    return this.t0Wall + t;
  }
}

/** Rounded milliseconds between two session-clock marks, or null if either is missing. */
export function ms(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  return Math.round((b - a) * 1000 * 10) / 10;
}

export interface ActionTimingInit {
  turn: number;
  index: number;
  command: string;
  frameT?: number | null;
  requestT?: number | null;
  headersT?: number | null;
  lineStartT?: number | null;
  lineDoneT?: number | null;
  dispatchedT?: number | null;
  appResponseT?: number | null;
  feedbackT?: number | null;
  extra?: Record<string, unknown>;
}

/** Session-clock marks (seconds) for one command. Derived ms via clocks(). */
export class ActionTiming {
  turn: number;
  index: number;
  command: string;
  frameT: number | null;
  requestT: number | null;
  headersT: number | null;
  lineStartT: number | null;
  lineDoneT: number | null;
  dispatchedT: number | null;
  appResponseT: number | null;
  feedbackT: number | null;
  extra: Record<string, unknown>;

  constructor(init: ActionTimingInit) {
    this.turn = init.turn;
    this.index = init.index;
    this.command = init.command;
    this.frameT = init.frameT ?? null;
    this.requestT = init.requestT ?? null;
    this.headersT = init.headersT ?? null;
    this.lineStartT = init.lineStartT ?? null;
    this.lineDoneT = init.lineDoneT ?? null;
    this.dispatchedT = init.dispatchedT ?? null;
    this.appResponseT = init.appResponseT ?? null;
    this.feedbackT = init.feedbackT ?? null;
    this.extra = { ...(init.extra ?? {}) };
  }

  clocks(): ClockValues {
    const headers = this.headersT !== null ? this.headersT : this.requestT;
    return {
      observation: ms(this.frameT, this.requestT),
      transport: ms(this.requestT, this.headersT),
      inference: ms(headers, this.lineStartT),
      dispatch: ms(this.lineDoneT, this.dispatchedT),
      app_response: ms(this.dispatchedT, this.appResponseT),
      feedback: ms(this.appResponseT, this.feedbackT),
      line: ms(this.lineStartT, this.lineDoneT),
      total: ms(this.frameT, this.dispatchedT),
    };
  }

  format(): string {
    const c = this.clocks();
    const f = (name: keyof ClockValues, short: string): string => {
      const v = c[name];
      return `${short}=${v === null ? '-' : Math.round(v).toString()}`;
    };
    return (
      [
        f('observation', 'obs'),
        f('transport', 'net'),
        f('inference', 'inf'),
        f('line', 'line'),
        f('dispatch', 'disp'),
        f('app_response', 'app'),
        f('feedback', 'fb'),
        f('total', 'total'),
      ].join(' ') + ' ms'
    );
  }

  toDict(): Record<string, unknown> {
    return {
      turn: this.turn,
      index: this.index,
      command: this.command,
      frame_t: this.frameT,
      request_t: this.requestT,
      headers_t: this.headersT,
      line_start_t: this.lineStartT,
      line_done_t: this.lineDoneT,
      dispatched_t: this.dispatchedT,
      app_response_t: this.appResponseT,
      feedback_t: this.feedbackT,
      extra: this.extra,
      clocks: this.clocks(),
    };
  }
}
