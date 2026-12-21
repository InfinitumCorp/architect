/**
 * How wide text is on a terminal. Ported from walidboulanouar/freefall
 * src/freefall/console.py (MIT; see third_party/freefall/).
 *
 * `length` counts code units; a terminal counts columns. CJK and emoji take
 * two, combining marks none, so padding by length misaligns the timing table.
 */
const ZERO = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
// East Asian Width W/F ranges (Unicode), plus emoji presentation blocks.
const WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55],
  [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff],
  [0x20000, 0x2fffd], [0x30000, 0x3fffd],
];

function isWide(cp: number): boolean {
  if (cp < 0x1100) return false;
  for (const [lo, hi] of WIDE) if (cp >= lo && cp <= hi) return true;
  return false;
}

/** The columns `text` takes on a terminal. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ZERO.test(ch)) continue;
    width += isWide(ch.codePointAt(0)!) ? 2 : 1;
  }
  return width;
}

/** `text` cut to `width` columns, ending in `ellipsis` when it was cut. */
export function truncate(text: string, width: number, ellipsis = '...'): string {
  if (displayWidth(text) <= width) return text;
  const keep = width - displayWidth(ellipsis);
  let out = '';
  let used = 0;
  for (const ch of text) {
    const step = displayWidth(ch);
    if (used + step > keep) break;
    out += ch;
    used += step;
  }
  return out + ellipsis;
}

/** `text` padded with spaces to `width` columns. */
export function pad(text: string, width: number, align: '<' | '>' | '^' = '<'): string {
  const fill = Math.max(0, width - displayWidth(text));
  if (align === '>') return ' '.repeat(fill) + text;
  if (align === '^') {
    const left = Math.floor(fill / 2);
    return ' '.repeat(left) + text + ' '.repeat(fill - left);
  }
  return text + ' '.repeat(fill);
}
