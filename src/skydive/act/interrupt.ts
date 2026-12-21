/**
 * Listen-only user-input monitor core: real user input interrupts the agent,
 * Esc twice kills. Ported from walidboulanouar/freefall src/freefall/act/interrupt.py
 * (MIT; see third_party/freefall/). The OS hooks (CGEvent tap, WH_*_LL) are
 * platform-native; this class holds the event-handling logic and accepts events
 * from any source via handle().
 */
import { KillSwitch } from '../killswitch.js';

export const ESC_KEYCODE_MAC = 53;
export const ESC_KEYCODE_WIN = 0x1b;

export type UserInputCallback = (kind: string, keycode: number | null, at: number) => void;

export class UserInputMonitor {
  lastUserInput: number | null = null;
  userEvents = 0;
  error: string | null = null;
  readonly escKeycode: number;

  constructor(
    readonly killswitch: KillSwitch,
    readonly onUserInput: UserInputCallback | null = null,
    readonly onKill: (() => void) | null = null,
    platform: string = process.platform,
    private readonly clock: () => number = () => performance.now() / 1000,
  ) {
    this.escKeycode = platform === 'win32' ? ESC_KEYCODE_WIN : ESC_KEYCODE_MAC;
  }

  /** Feed an event. Our own injected (tagged) events are ignored. */
  handle(kind: string, keycode: number | null, tagged: boolean, now?: number): void {
    if (tagged) return;
    const t = now ?? this.clock();
    if (kind === 'key_down' && keycode === this.escKeycode) {
      if (this.killswitch.onEscape(t) && this.onKill) {
        this.onKill();
        return;
      }
    }
    this.lastUserInput = t;
    this.userEvents += 1;
    // The event's own time: the brain judges a confirmation's answer keys by it.
    if (this.onUserInput) this.onUserInput(kind, keycode, t);
  }

  idleFor(): number {
    if (this.lastUserInput === null) return Infinity;
    return this.clock() - this.lastUserInput;
  }
}
