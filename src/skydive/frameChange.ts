/**
 * Pure loop-state helpers ported from walidboulanouar/freefall
 * src/freefall/brain/loop.py (MIT): Brain._answers_prompt, _asked, _repeats,
 * _already_changing, _small_change.
 */
export const ANSWER_GRACE_S = 0.1;
export const RETURN_KEYCODES: ReadonlySet<number> =
  process.platform === 'win32' ? new Set([0x0d]) : new Set([36, 76]);
export const REPLAN_MIN_AREA = 0.02;

/** Judge whether a key press (monotonic seconds) answered a terminal confirmation. */
export class PromptWindow {
  askedT = Number.NEGATIVE_INFINITY;
  answeredT = Number.NEGATIVE_INFINITY;
  answering = false;

  answersPrompt(keycode: number | null, at: number): boolean {
    if (at < this.askedT) return false;
    if (this.answering) return true;
    return at < this.answeredT || (keycode !== null && RETURN_KEYCODES.has(keycode) && at - this.answeredT < ANSWER_GRACE_S);
  }
}

export interface FrameLike {
  width: number;
  height: number;
  meta: Record<string, unknown>;
}

/** A turn that said something and did nothing else. */
export function asked(turnVerbs: ReadonlySet<string>): boolean {
  if (!turnVerbs.has('say')) return false;
  for (const v of turnVerbs) if (!['say', 'note', 'task'].includes(v)) return false;
  return true;
}

/** Tracks whether a turn starts a third copy of the same actions. */
export class RepeatTracker {
  turnActions: string[] = [];
  prevActions: string[] = [];
  repeatStreak = 0;

  repeats(asWritten: string): boolean {
    const i = this.turnActions.length;
    this.turnActions.push(asWritten);
    if (this.repeatStreak < 1) return false;
    const prev = this.prevActions.slice(0, i + 1);
    return prev.length === this.turnActions.length && prev.every((v, k) => v === this.turnActions[k]);
  }
}

function numRect(v: unknown): [number, number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number')) return null;
  return v as [number, number, number, number];
}

/** Areas that already changed on their own earlier in a task. */
export class ChangingAreas {
  areas: Array<[number, number, number, number]> = [];

  alreadyChanging(f: FrameLike, margin = 8): boolean {
    const rect = numRect(f.meta.changed_rect);
    if (!rect) return false;
    const [x, y, w, h] = rect;
    const known = this.areas.some(
      ([ax, ay, aw, ah]) => x >= ax - margin && y >= ay - margin && x + w <= ax + aw + margin && y + h <= ay + ah + margin,
    );
    if (!known) this.areas = [...this.areas, rect].slice(-16);
    return known;
  }
}

/** True when the client says only a small region changed ([] = none). */
export function smallChange(f: FrameLike, base: FrameLike | null = null, replanMinArea = REPLAN_MIN_AREA): boolean {
  if (base && (JSON.stringify(f.meta.windows) !== JSON.stringify(base.meta.windows) || f.width !== base.width || f.height !== base.height)) {
    return false;
  }
  const rect = f.meta.changed_rect;
  if (!Array.isArray(rect)) return false;
  if (rect.length === 0) return true;
  if (rect.length !== 4) return false;
  return (rect[2] as number) * (rect[3] as number) < replanMinArea * f.width * f.height;
}
