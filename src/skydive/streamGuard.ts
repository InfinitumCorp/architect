/**
 * Run each streamed line once.
 * Ported from walidboulanouar/freefall src/freefall/brain/stream_guard.py (MIT).
 *
 * Transports can deliver the same text twice, out of order, or restart a reply.
 * Positioned deltas (`Delta`) are turned back into the reply's text, in order
 * and once. Plain strings carry no position and pass through unchanged.
 */

export const MAX_PENDING = 256;

export class Delta {
  constructor(
    public readonly text: string,
    public readonly offset = 0,
    public readonly attempt = 0,
  ) {}
  toString(): string {
    return this.text;
  }
}

export class StreamGuard {
  text = '';
  attempt = 0;
  private got = '';
  private pending = new Map<number, string>();
  repeats = 0;
  reordered = 0;
  restarts = 0;
  diverged: string | null = null;

  get missing(): number {
    return this.pending.size;
  }

  /** The new text to pass on ('' when the chunk adds nothing yet). */
  feed(chunk: string | Delta): string {
    if (this.diverged !== null) return '';
    if (!(chunk instanceof Delta)) {
      this.got += chunk;
      return this.emit();
    }
    if (!Number.isInteger(chunk.offset) || !Number.isInteger(chunk.attempt)) {
      return this.stop('a chunk with a non-integer offset or attempt');
    }
    if (chunk.attempt < this.attempt) {
      this.repeats++;
      return '';
    }
    if (chunk.attempt > this.attempt) {
      this.attempt = chunk.attempt;
      this.restarts++;
      this.got = '';
      this.pending.clear();
    }
    const o = chunk.offset;
    const s = chunk.text;
    if (o < 0) return this.stop('a chunk with a negative offset');
    const end = o + s.length;
    const have = this.got.length;
    const DIFF = 'the same part of the reply arrived with different text';
    if (end <= have) {
      if (this.got.slice(o, end) !== s) return this.stop(DIFF);
      this.repeats++;
      return '';
    }
    if (o > have) {
      const prior = this.pending.get(o);
      if (prior !== undefined && prior !== s) return this.stop(DIFF);
      if (prior !== undefined) {
        this.repeats++;
        return '';
      }
      if (this.pending.size >= MAX_PENDING) return this.stop('too many chunks out of order');
      this.pending.set(o, s);
      this.reordered++;
      return '';
    }
    if (this.got.slice(o) !== s.slice(0, have - o)) return this.stop(DIFF);
    this.got += s.slice(have - o);
    this.drain();
    return this.emit();
  }

  private drain(): void {
    const DIFF = 'the same part of the reply arrived with different text';
    while (this.pending.size) {
      const have = this.got.length;
      const ready = [...this.pending.keys()].filter((o) => o <= have).sort((a, b) => a - b);
      if (!ready.length) return;
      for (const o of ready) {
        const s = this.pending.get(o)!;
        this.pending.delete(o);
        if (o + s.length <= this.got.length) {
          if (this.got.slice(o, o + s.length) !== s) {
            this.stop(DIFF);
            return;
          }
          continue;
        }
        if (this.got.slice(o) !== s.slice(0, this.got.length - o)) {
          this.stop(DIFF);
          return;
        }
        this.got += s.slice(this.got.length - o);
      }
    }
  }

  private emit(): string {
    if (this.diverged !== null) return '';
    const n = this.text.length;
    const RESTART = 'the model started its reply over with different lines';
    if (this.got.length <= n) {
      if (this.text.slice(0, this.got.length) !== this.got) return this.stop(RESTART);
      return '';
    }
    if (this.got.slice(0, n) !== this.text) return this.stop(RESTART);
    const fresh = this.got.slice(n);
    this.text = this.got;
    return fresh;
  }

  private stop(why: string): string {
    this.diverged = why;
    this.pending.clear();
    return '';
  }
}
