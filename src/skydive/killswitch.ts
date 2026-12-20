/**
 * Kill switch: Esc twice within 1 s stops everything. Pure logic + flag.
 * Ported from walidboulanouar/freefall src/freefall/safety/killswitch.py (MIT).
 */
export class KillSwitch {
  private lastEsc: number | null = null;
  private _stopped = false;
  reason: string | null = null;
  constructor(public readonly windowS = 1.0) {}

  /** Feed an Esc key-down at time t (seconds). True if this triggers the stop. */
  onEscape(t: number): boolean {
    if (this.lastEsc !== null && t - this.lastEsc >= 0 && t - this.lastEsc <= this.windowS) {
      this.trigger('Esc pressed twice');
      this.lastEsc = null;
      return true;
    }
    this.lastEsc = t;
    return false;
  }

  trigger(reason: string): void {
    if (!this._stopped) {
      this.reason = reason;
      this._stopped = true;
    }
  }

  get stopped(): boolean {
    return this._stopped;
  }
}
