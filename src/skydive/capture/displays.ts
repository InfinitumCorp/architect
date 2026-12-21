/**
 * Display geometry helpers: hit testing and selection.
 * Ported from walidboulanouar/freefall src/freefall/capture/displays.py (MIT).
 * Native enumeration (Quartz / Win32) is injected by the host; this module is
 * the platform-independent selection logic.
 */
import type { DisplayGeometry } from './types.js';

export interface DisplaySource {
  listDisplays(): DisplayGeometry[] | Promise<DisplayGeometry[]>;
  cursorPosition(): [number, number] | Promise<[number, number]>;
}

/** The display containing (x, y), if any (half-open bounds). */
export function displayAt(x: number, y: number, displays: DisplayGeometry[]): DisplayGeometry | null {
  for (const d of displays) {
    if (d.x <= x && x < d.x + d.widthPt && d.y <= y && y < d.y + d.heightPt) return d;
  }
  return null;
}

/** index 0 = display under the cursor; 1..N = sorted list (main first). */
export async function pickDisplay(index: number, source: DisplaySource): Promise<DisplayGeometry> {
  const displays = await source.listDisplays();
  if (displays.length === 0) {
    throw new Error('no active display: the screen is asleep or locked, wake it and retry');
  }
  if (index > 0) return displays[Math.min(index, displays.length) - 1];
  const [x, y] = await source.cursorPosition();
  return displayAt(x, y, displays) ?? displays[0];
}
