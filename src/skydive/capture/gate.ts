/**
 * Pure image helpers: downscale, JPEG encode and change gating.
 * Ported from walidboulanouar/freefall src/freefall/capture/gate.py (MIT).
 * Images are RGB rasters (`RasterImage`); the JPEG encoder is pure TS.
 */
import { encodeJpeg, type RasterImage } from './jpeg.js';

export const THUMB_WIDTH = 96;
export const THUMB_HEIGHT = 60;

/** Python's round(): ties go to the even neighbour. */
function pyRound(v: number): number {
  const f = Math.floor(v);
  const diff = v - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Size with the long edge capped at max_edge, aspect kept, never upscaled. */
export function fitSize(width: number, height: number, maxEdge: number): [number, number] {
  const longEdge = Math.max(width, height);
  if (longEdge <= maxEdge) return [width, height];
  const s = maxEdge / longEdge;
  return [Math.max(1, pyRound(width * s)), Math.max(1, pyRound(height * s))];
}

/** Bilinear resample of an RGB raster to (width, height). */
export function resize(img: RasterImage, width: number, height: number): RasterImage {
  if (width === img.width && height === img.height) return img;
  const out = new Uint8Array(width * height * 3);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    // pixel-center mapping, clamped at the edges
    let fy = (y + 0.5) * sy - 0.5;
    if (fy < 0) fy = 0;
    if (fy > img.height - 1) fy = img.height - 1;
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, img.height - 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      let fx = (x + 0.5) * sx - 0.5;
      if (fx < 0) fx = 0;
      if (fx > img.width - 1) fx = img.width - 1;
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, img.width - 1);
      const wx = fx - x0;
      const i00 = (y0 * img.width + x0) * 3;
      const i10 = (y0 * img.width + x1) * 3;
      const i01 = (y1 * img.width + x0) * 3;
      const i11 = (y1 * img.width + x1) * 3;
      const o = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = img.data[i00 + c] * (1 - wx) + img.data[i10 + c] * wx;
        const bottom = img.data[i01 + c] * (1 - wx) + img.data[i11 + c] * wx;
        out[o + c] = Math.round(top * (1 - wy) + bottom * wy);
      }
    }
  }
  return { width, height, data: out };
}

export function downscale(img: RasterImage, maxEdge: number): RasterImage {
  const [w, h] = fitSize(img.width, img.height, maxEdge);
  if (w === img.width && h === img.height) return img;
  return resize(img, w, h);
}

/** Encode an RGB raster as baseline JPEG (default quality 70). */
export function encodeJpegImage(img: RasterImage, quality = 70): Uint8Array {
  return encodeJpeg(img, { quality });
}

/** 8-bit gray thumbnail, 96x60, bilinear (PIL "L" then resize). */
export function thumbnail(img: RasterImage): RasterImage {
  const n = img.width * img.height;
  const gray = new Uint8Array(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const p = i * 3;
    // ITU-R 601-2 luma (Pillow's convert("L"))
    const l = Math.round(img.data[p] * (299 / 1000) + img.data[p + 1] * (587 / 1000) + img.data[p + 2] * (114 / 1000));
    gray[j] = l;
    gray[j + 1] = l;
    gray[j + 2] = l;
  }
  return resize({ width: img.width, height: img.height, data: gray }, THUMB_WIDTH, THUMB_HEIGHT);
}

/** Mean absolute difference of two gray thumbnails, 0..255. null -> 255. */
export function diffScore(a: RasterImage | null, b: RasterImage): number {
  if (a === null) return 255.0;
  if (a.width !== b.width || a.height !== b.height) throw new Error('thumbnails differ in size');
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 3) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / (a.width * a.height);
}

export interface GateResult {
  keep: boolean;
  changed: boolean;
  score: number;
}

/**
 * Keep a frame when it differs enough from the last kept frame, or when
 * `heartbeatS` has passed so the model never works from a stale view.
 */
export class ChangeGate {
  lastThumb: RasterImage | null = null;
  lastKeptT: number | null = null;
  constructor(readonly threshold = 1.5, readonly heartbeatS = 2.0) {}

  /** Return {keep, changed, score}. */
  check(img: RasterImage, t: number): GateResult {
    const th = thumbnail(img);
    const score = diffScore(this.lastThumb, th);
    const changed = score >= this.threshold;
    const heartbeat = this.lastKeptT === null || t - this.lastKeptT >= this.heartbeatS;
    const keep = changed || heartbeat;
    if (keep) {
      this.lastThumb = th;
      this.lastKeptT = t;
    }
    return { keep, changed, score };
  }
}
