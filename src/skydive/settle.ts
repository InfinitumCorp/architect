/**
 * Settle / screen-moved logic ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT): Brain._settle, screen_moved,
 * _moved_since_mutation.
 */
import type { FrameRing } from './capture/ring.js';

export interface MutatingCmd {
  verb: string;
  args: { keys?: string[] } & Record<string, unknown>;
  asWritten: string;
}

export class Settler {
  lastDispatchT: number | null = null;
  lastDispatchClientT: number | null = null;
  lastPostedClientT: number | null = null;
  lastMutatingCmd: MutatingCmd | null = null;
  seqAtMutation: number | null = null;
  changesAtMutation: number | null = null;
  feedback: string[] = [];

  constructor(
    readonly ring: FrameRing,
    readonly opts: { dryRun?: boolean; appResponseTimeoutS: number },
  ) {}

  /** Record a dispatched action so later settle calls can judge it. */
  markDispatch(t: number, cmd: MutatingCmd | null, clientT: number | null = null, postedClientT: number | null = null): void {
    this.lastDispatchT = t;
    this.lastDispatchClientT = clientT;
    this.lastPostedClientT = postedClientT;
    this.lastMutatingCmd = cmd;
    this.seqAtMutation = this.ring.seq;
    this.changesAtMutation = this.ring.changes;
  }

  /** The ring counted a changed frame since the last click or Return. */
  movedSinceMutation(clientT: number | null): boolean {
    const c0 = this.changesAtMutation;
    const changes = this.ring.changes;
    if (c0 === null || changes <= c0) return false;
    if (clientT === null || this.seqAtMutation === null) return true;
    const seq0 = this.seqAtMutation;
    const fresh = this.ring.latest(1 << 16).filter((f) => f.changed && f.seq > seq0);
    if (fresh.length < changes - c0) return true;
    for (const f of fresh) {
      const cap = f.meta.captured;
      if (typeof cap !== 'number' || cap >= clientT) return true;
    }
    return false;
  }

  /** True when a click or Return since the last settle changed nothing on screen. */
  async settle(): Promise<boolean> {
    let noChange = false;
    if (!this.opts.dryRun && this.lastDispatchT !== null) {
      const changed = await this.ring.waitChangeAfter(this.lastDispatchT, this.opts.appResponseTimeoutS, this.lastDispatchClientT);
      const moved = this.movedSinceMutation(this.lastPostedClientT);
      const cmd = this.lastMutatingCmd;
      if (changed === null && !moved && cmd !== null) {
        if (cmd.verb === 'press' && (cmd.args.keys ?? []).includes('return')) {
          noChange = true;
          this.feedback.push(
            `No visible screen change after ${cmd.asWritten}. In web browsers or background mode, Return may not submit the form: try clicking the Search or Submit button or focusing the field first.`,
          );
        } else if (['click', 'double', 'el_press'].includes(cmd.verb)) {
          noChange = true;
          this.feedback.push(`No visible screen change after ${cmd.asWritten}. Verify the target position or try a different control.`);
        }
      }
      this.lastMutatingCmd = null;
    }
    return noChange;
  }

  /** True: changed frame shows the action; false: newer frames, none changed; null: cannot tell. */
  async screenMoved(): Promise<boolean | null> {
    if (this.lastDispatchT === null || this.seqAtMutation === null) return null;
    const changed = await this.ring.waitChangeAfter(this.lastDispatchT, this.opts.appResponseTimeoutS, this.lastDispatchClientT);
    if (changed !== null || this.movedSinceMutation(this.lastPostedClientT)) return true;
    const newest = this.ring.newest();
    return newest !== null && newest.seq > this.seqAtMutation ? false : null;
  }
}
