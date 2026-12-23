/**
 * Mid-stream stale-plan detection ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT): Brain._replan_watch, _same_elements.
 * Copyright (c) walidboulanouar.
 */
import type { FrameRing } from './capture/ring.js';
import type { CaptureFrame } from './capture/types.js';
import type { Answer, Question } from './decide/base.js';
import { needsReplan } from './decide/base.js';
import type { AxElementTable, ElementStore } from './elements.js';
import { ChangingAreas, smallChange } from './frameChange.js';

export interface ReplanDeps {
  ring: FrameRing;
  decide: (questions: Question[], text: string, images: readonly CaptureFrame[]) => Promise<Answer[] | null>;
  interrupt: (reason: string) => void;
  print?: (msg: string) => void;
  log?: (type: string, fields: Record<string, unknown>) => void;
  elements?: ElementStore | null;
  pollMs?: number;
}

export class ReplanWatcher {
  task = '';
  confirmed: string[] = [];
  feedback: string[] = [];
  /** The accessibility table the planner was shown this turn. */
  table: AxElementTable | null = null;
  lastDispatchT: number | null = null;
  replansSkipped = 0;
  readonly areas = new ChangingAreas();

  constructor(readonly deps: ReplanDeps) {}

  /** True when frame `f` was read with the very table this turn planned on. */
  async sameElements(f: CaptureFrame, base: CaptureFrame | null): Promise<boolean> {
    const planned = this.table;
    const store = this.deps.elements ?? null;
    if (!planned || !store || !base) return false;
    if (JSON.stringify(f.meta.windows) !== JSON.stringify(base.meta.windows) || f.width !== base.width || f.height !== base.height) return false;
    const now = await store.waitFor(f.seq, f.width, f.height, 200);
    if (!now || now.frameSeq < f.seq) return false;
    return now === planned || now.table === planned.table || JSON.stringify([...now.elements]) === JSON.stringify([...planned.elements]);
  }

  /** Loops until a replan interrupt fires or `signal` aborts. Resolves true when it interrupted. */
  async run(requestT: number, signal?: AbortSignal): Promise<boolean> {
    let checked = 0;
    const base = this.deps.ring.newest();
    const poll = this.deps.pollMs ?? 100;
    for (;;) {
      await new Promise<void>((r) => setTimeout(r, poll));
      if (signal?.aborted) return false;
      const f = this.deps.ring.newest();
      if (!f || !f.changed || f.t <= requestT || f.seq <= checked) continue;
      if (this.lastDispatchT !== null && f.t - this.lastDispatchT < 1.0) continue;
      checked = f.seq;
      if (smallChange(f, base)) continue;
      if (this.areas.alreadyChanging(f) && (await this.sameElements(f, base))) {
        this.replansSkipped++;
        this.deps.log?.('replan_skipped', { frame_seq: f.seq, why: 'same elements, area already changing' });
        continue;
      }
      const plan = this.confirmed.slice(-6).join('; ') || this.task;
      const answers = await this.deps.decide([needsReplan()], `Task: ${this.task}\nPlan so far: ${plan}`, [f]);
      const p = answers?.[0]?.probability ?? 0;
      if (answers && p >= 0.6) {
        this.deps.print?.(`needs_replan p=${p.toFixed(2)}: stopping this turn`);
        this.feedback.push('The screen changed unexpectedly; re-plan from the new screenshot.');
        this.deps.interrupt('needs_replan');
        return true;
      }
    }
  }
}
