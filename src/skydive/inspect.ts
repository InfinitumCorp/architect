/**
 * Region inspect: crop a region of the newest frame (upscaled for legibility)
 * for the next turn, plus an accessibility-chain hint at the region center.
 * Ported from walidboulanouar/freefall src/freefall/brain/loop.py `_inspect` (MIT).
 */
import { encodeJpeg, type RasterImage } from './capture/jpeg.js';
import type { CaptureFrame } from './capture/types.js';
import { Mapping } from './mapping.js';

export interface InspectArgs { x: number; y: number; w: number; h: number }
export type JpegDecoder = (jpeg: Uint8Array) => Promise<RasterImage>;
export interface AxLabeled { label(): string }
export type AxChain = (gx: number, gy: number) => AxLabeled[];
export interface InspectResult { image: CaptureFrame | null; feedback: string[] }

/** Default decoder: sharp (already installed in the tree), loaded lazily. */
export const sharpDecoder: JpegDecoder = async (jpeg) => {
  const sharp = (await import('sharp')).default;
  const { data, info } = await sharp(Buffer.from(jpeg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
};

/** Bilinear-free box resize (nearest) of an RGB raster. */
function resize(img: RasterImage, w: number, h: number): RasterImage {
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y * img.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / w));
      const s = (sy * img.width + sx) * 3;
      const d = (y * w + x) * 3;
      out[d] = img.data[s]; out[d + 1] = img.data[s + 1]; out[d + 2] = img.data[s + 2];
    }
  }
  return { width: w, height: h, data: out };
}

export async function inspectRegion(
  args: InspectArgs, frame: CaptureFrame,
  opts: { decode?: JpegDecoder; axChain?: AxChain | null } = {},
): Promise<InspectResult> {
  const feedback: string[] = [];
  const left = Math.max(0, args.x), top = Math.max(0, args.y);
  const right = Math.min(frame.width, args.x + args.w), bottom = Math.min(frame.height, args.y + args.h);
  if (right <= left || bottom <= top) return { image: null, feedback: ['inspect failed: region outside the screenshot'] };
  const box = `(${left}, ${top}, ${right}, ${bottom})`;
  let image: CaptureFrame;
  try {
    const src = await (opts.decode ?? sharpDecoder)(frame.jpeg);
    const cw = right - left, ch = bottom - top;
    const crop = new Uint8Array(cw * ch * 3);
    for (let y = 0; y < ch; y++) {
      const s = ((top + y) * src.width + left) * 3;
      crop.set(src.data.subarray(s, s + cw * 3), y * cw * 3);
    }
    let out: RasterImage = { width: cw, height: ch, data: crop };
    const scale = Math.min(4.0, 640 / Math.max(cw, ch, 1));
    if (scale > 1) out = resize(out, Math.trunc(cw * scale), Math.trunc(ch * scale));
    image = {
      jpeg: encodeJpeg(out, { quality: 80 }), width: out.width, height: out.height, t: frame.t,
      seq: 0, display: null, changed: true, diff: 0, label: `inspect ${box}`, meta: {},
    };
  } catch (e) {
    return { image: null, feedback: [`inspect failed: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (opts.axChain && frame.display) {
    // Right/bottom edges are exclusive; mapping uses pixel centers.
    const [gx, gy] = Mapping.forFrame(frame).toGlobal((left + right - 1) / 2, (top + bottom - 1) / 2);
    let chain: AxLabeled[] = [];
    try { chain = opts.axChain(gx, gy); } catch { chain = []; }
    if (chain.length) feedback.push(`AX at inspect ${box} center: ` + chain.slice(0, 3).map((e) => e.label()).join(' < '));
  }
  return { image, feedback };
}
