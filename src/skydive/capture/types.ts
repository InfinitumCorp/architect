/**
 * Capture value types shared by the ring, gate and capturer.
 * Ported from walidboulanouar/freefall src/freefall/types.py (MIT).
 */

/** Where a captured display sits in global screen space. */
export interface DisplayGeometry {
  displayId: number;
  x: number;
  y: number;
  widthPt: number;
  heightPt: number;
  /** Backing pixels per point (Retina = 2). */
  scale: number;
  isMain: boolean;
}

/** One captured, downscaled, JPEG-encoded screen frame. */
export interface CaptureFrame {
  jpeg: Uint8Array;
  width: number;
  height: number;
  /** Session clock seconds at capture. */
  t: number;
  seq: number;
  display: DisplayGeometry | null;
  /** Passed the change gate. */
  changed: boolean;
  /** Change score vs previous kept frame (0..255). */
  diff: number;
  label: string;
  meta: Record<string, unknown>;
}

export function makeFrame(init: Partial<CaptureFrame> & { jpeg: Uint8Array; width: number; height: number; t: number }): CaptureFrame {
  return {
    seq: 0,
    display: null,
    changed: true,
    diff: 0,
    label: '',
    meta: {},
    ...init,
  };
}

/** A screen grab backend returns an RGB raster already at the target size. */
export interface CaptureBackend {
  name: string;
  grab(display: DisplayGeometry, maxEdge: number): Promise<import('./jpeg.js').RasterImage> | import('./jpeg.js').RasterImage;
}
