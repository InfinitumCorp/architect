/**
 * Executor: runs validated commands as OS input (live) or plans them (dry-run).
 * Ported from walidboulanouar/freefall src/freefall/act/executor.py (MIT).
 */
import type { Command } from '../commands.js';
import { ELEMENT_VERBS } from '../commands.js';
import type { SessionClock } from '../clock.js';
import { KillSwitch } from '../killswitch.js';
import { Mapping, type FrameInfo } from '../mapping.js';
import { HeldState, OSEvent, planEvents, releaseAll } from './events.js';

export const INPUT_VERBS = new Set([
  'move', 'click', 'double', 'drag', 'scroll', 'type', 'press', 'hold', 'release', 'wait',
]);

/** Why a type line of `n` characters is refused where one line types at most `limit`, else null. */
export function typeRefusal(n: number, limit: number): string | null {
  if (n <= limit) return null;
  return (
    `type of ${n} characters refused: this computer types at most ${limit} characters in one ` +
    'type line. Nothing was typed. Split the text into type lines of at most ' +
    `${limit} characters each.`
  );
}

export interface InputBackend {
  post(ev: OSEvent): void;
  /** A backend that types one character at a time limits one type line. */
  max_type_chars?: number;
}

/** Dry-run backend: accepts events and records them, posts nothing. */
export class RecordingBackend implements InputBackend {
  readonly posted: OSEvent[] = [];
  constructor(public readonly max_type_chars?: number) {}
  post(ev: OSEvent): void {
    this.posted.push(ev);
  }
}

export interface ExecResult {
  command: Command;
  events: OSEvent[];
  /** Session time the last OS event was posted. */
  postedT: number | null;
  /** A remote client's own clock when it posted the input (its ack's `at`). */
  postedClientT: number | null;
  injected: boolean;
  error: string | null;
  openedApp: string | null;
  /** What an `open` opened, as the client reports it: app | folder | url | draft. */
  openedKind: string | null;
}

export interface ExecutorOptions {
  backend: InputBackend;
  clock: SessionClock;
  killswitch?: KillSwitch;
  live?: boolean;
  /** Sleep implementation (tests can make it immediate). */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Executor {
  readonly backend: InputBackend;
  readonly clock: SessionClock;
  readonly killswitch: KillSwitch;
  readonly live: boolean;
  private readonly sleep: (ms: number) => Promise<void>;
  userEventCount: (() => number) | null = null;
  readonly held = new HeldState();
  /** Where the last posted pointer event went, and where the held mouse button went down. */
  pointer: [number, number] | null = null;
  pressedAt: [number, number] | null = null;

  constructor(opts: ExecutorOptions) {
    this.backend = opts.backend;
    this.clock = opts.clock;
    this.killswitch = opts.killswitch ?? new KillSwitch();
    this.live = opts.live === true;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  async execute(cmd: Command, frame: FrameInfo | null): Promise<ExecResult> {
    const res: ExecResult = {
      command: cmd,
      events: [],
      postedT: null,
      postedClientT: null,
      injected: false,
      error: null,
      openedApp: null,
      openedKind: null,
    };
    if (ELEMENT_VERBS.has(cmd.verb)) {
      res.error = 'element commands need a client with an element table';
      return res;
    }
    if (cmd.verb === 'open' && this.live) {
      res.error = 'open needs the Freefall app client';
      return res;
    }
    if (cmd.verb === 'copy' && this.live) {
      res.error = 'copy needs the Freefall app client';
      return res;
    }
    if (!INPUT_VERBS.has(cmd.verb)) {
      res.postedT = this.clock.now();
      return res;
    }
    const limit = this.backend.max_type_chars;
    if (cmd.verb === 'type' && limit !== undefined) {
      res.error = typeRefusal(String(cmd.args.text ?? '').length, limit);
      if (res.error) return res;
    }
    try {
      const mapping = frame !== null ? Mapping.forFrame(frame) : null;
      res.events = planEvents(cmd, mapping, cloneHeld(this.held));
    } catch (e) {
      res.error = e instanceof Error ? e.message : String(e);
      return res;
    }
    try {
      await this.postEvents(res);
    } catch (e) {
      this.releaseAll();
      throw e;
    }
    if (res.error) this.releaseAll();
    res.postedT = this.clock.now();
    res.injected = this.live && res.error === null;
    return res;
  }

  private async postEvents(res: ExecResult): Promise<void> {
    let prev: OSEvent | null = null;
    const count = this.live && res.command.verb === 'type' ? this.userEventCount : null;
    const before = count ? count() : 0;
    let posted = 0;
    for (let index = 1; index <= res.events.length; index++) {
      const ev = res.events[index - 1];
      if (this.killswitch.stopped) {
        res.error = 'stopped by kill switch';
        break;
      }
      if (ev.kind === 'sleep') {
        await this.sleep(ev.ms ?? 0);
        continue;
      }
      if (this.live && prev && prev.kind === 'mouse_move' && ev.kind === 'mouse_down') {
        await this.sleep(15); // let the target see hover before the press
      }
      if (this.killswitch.stopped) {
        res.error = 'stopped by kill switch';
        break;
      }
      this.backend.post(ev);
      posted = index;
      if (this.live && ev.kind === 'unicode') {
        await this.sleep(0);
        if (this.killswitch.stopped) {
          res.error = 'stopped by kill switch';
          break;
        }
        if (count && count() !== before) {
          res.error = 'typing interrupted by user input';
          break;
        }
      }
      if (ev.kind === 'key_down' && ev.key && !this.held.keys.includes(ev.key)) {
        this.held.keys.push(ev.key);
      } else if (ev.kind === 'key_up' && ev.key && this.held.keys.includes(ev.key)) {
        this.held.keys.splice(this.held.keys.indexOf(ev.key), 1);
      } else if (ev.kind === 'mouse_down') {
        this.held.button = ev.button ?? 'left';
        this.pressedAt = ev.x != null && ev.y != null ? [ev.x, ev.y] : this.pointer;
      } else if (ev.kind === 'mouse_up') {
        this.held.button = null;
        this.pressedAt = null;
      }
      if (ev.x != null && ev.y != null) this.pointer = [ev.x, ev.y];
      prev = ev;
    }
    if (this.live && res.error) res.events.length = posted;
  }

  /**
   * Let go of every held key and button. A held mouse button is dragged back
   * to where it went down and let go there. Posts even after the kill switch.
   */
  releaseAll(): OSEvent[] {
    const back = this.held.button ? this.pressedAt : null;
    this.pressedAt = null;
    let evs = releaseAll(this.held);
    if (back !== null) {
      const [x, y] = back;
      const button = evs[0]?.button ?? 'left';
      evs = [
        { kind: 'mouse_drag', x, y, button },
        ...evs.map((e) => (e.kind === 'mouse_up' ? { ...e, x, y } : e)),
      ];
      this.pointer = back;
    }
    for (const ev of evs) {
      try {
        this.backend.post(ev);
      } catch {
        // releasing must never fail the caller
      }
    }
    return evs;
  }
}

function cloneHeld(held: HeldState): HeldState {
  const copy = new HeldState();
  copy.keys = [...held.keys];
  copy.button = held.button;
  return copy;
}
