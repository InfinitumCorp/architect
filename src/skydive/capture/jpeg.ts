/**
 * Pure-TypeScript baseline JPEG encoder (8-bit RGB, 4:4:4, standard Huffman
 * tables) for screen frames. Ported to stand in for Pillow's
 * `Image.save(..., format="JPEG", quality=q, optimize=False)` used by
 * walidboulanouar/freefall src/freefall/capture/gate.py (MIT), so the capture
 * path has no native dependency.
 */

export interface RasterImage {
  width: number;
  height: number;
  /** RGB, 3 bytes per pixel, row-major. */
  data: Uint8Array;
}

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

// ITU T.81 Annex K.1 quantization tables (natural order).
const STD_LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const STD_CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
];

// Annex K.3 Huffman tables (bits count per length, values).
const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_LUMA_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_CHROMA_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_LUMA_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119];
const AC_CHROMA_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

interface HuffTable {
  /** code for each symbol, and its bit length */
  code: Int32Array;
  size: Uint8Array;
}

function buildHuff(bits: readonly number[], vals: readonly number[]): HuffTable {
  const code = new Int32Array(256);
  const size = new Uint8Array(256);
  let c = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      const sym = vals[k++];
      code[sym] = c;
      size[sym] = len;
      c++;
    }
    c <<= 1;
  }
  return { code, size };
}

const DC_LUMA = buildHuff(DC_LUMA_BITS, DC_LUMA_VALS);
const DC_CHROMA = buildHuff(DC_CHROMA_BITS, DC_CHROMA_VALS);
const AC_LUMA = buildHuff(AC_LUMA_BITS, AC_LUMA_VALS);
const AC_CHROMA = buildHuff(AC_CHROMA_BITS, AC_CHROMA_VALS);

/** Quality-scaled quantization table in zigzag order (values clamped to 1..255). */
function quantTable(base: readonly number[], quality: number): Uint8Array {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  const out = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const v = Math.floor((base[i] * scale + 50) / 100);
    out[i] = Math.min(255, Math.max(1, v));
  }
  return out;
}

class ByteWriter {
  private buf = new Uint8Array(1 << 16);
  private len = 0;
  private bitBuf = 0;
  private bitCount = 0;
  byte(b: number): void {
    if (this.len === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = b & 0xff;
  }
  u16(v: number): void {
    this.byte(v >> 8);
    this.byte(v);
  }
  bytes(b: ArrayLike<number>): void {
    for (let i = 0; i < b.length; i++) this.byte(b[i]);
  }
  bits(value: number, count: number): void {
    for (let i = count - 1; i >= 0; i--) {
      this.bitBuf = (this.bitBuf << 1) | ((value >> i) & 1);
      this.bitCount++;
      if (this.bitCount === 8) {
        const b = this.bitBuf & 0xff;
        this.byte(b);
        if (b === 0xff) this.byte(0x00); // byte stuffing
        this.bitBuf = 0;
        this.bitCount = 0;
      }
    }
  }
  flushBits(): void {
    if (this.bitCount > 0) {
      const pad = 8 - this.bitCount;
      this.bits((1 << pad) - 1, pad);
    }
  }
  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

// Separable 8-point DCT-II (rows then columns), scaled by 1/8 with alpha(0)=1/sqrt(2).
const COS = new Float64Array(64);
for (let x = 0; x < 8; x++) {
  for (let u = 0; u < 8; u++) {
    COS[x * 8 + u] = Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
}
const ALPHA = new Float64Array(8);
ALPHA[0] = 1 / Math.SQRT2;
for (let i = 1; i < 8; i++) ALPHA[i] = 1;

const block = new Float64Array(64);
const tmp = new Float64Array(64);
const coeffs = new Float64Array(64);
const zz = new Int32Array(64);

/** In-place FDCT of an 8x8 block (already level-shifted) into `coeffs`. */
function fdct(src: Float64Array): void {
  // rows
  for (let y = 0; y < 8; y++) {
    const off = y * 8;
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let x = 0; x < 8; x++) sum += src[off + x] * COS[x * 8 + u];
      tmp[off + u] = sum * ALPHA[u];
    }
  }
  // columns
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < 8; y++) sum += tmp[y * 8 + u] * COS[y * 8 + v];
      coeffs[v * 8 + u] = (sum * ALPHA[v]) / 4;
    }
  }
}

function category(v: number): number {
  let a = v < 0 ? -v : v;
  let n = 0;
  while (a > 0) {
    n++;
    a >>= 1;
  }
  return n;
}

function encodeBlock(w: ByteWriter, q: Uint8Array, dc: HuffTable, ac: HuffTable, prevDc: number): number {
  // quantize into zigzag order
  for (let i = 0; i < 64; i++) {
    const idx = ZIGZAG[i];
    zz[i] = Math.round(coeffs[idx] / q[i]);
  }
  // DC difference
  const diff = zz[0] - prevDc;
  const cat = category(diff);
  w.bits(dc.code[cat], dc.size[cat]);
  if (cat > 0) {
    const v = diff < 0 ? diff + (1 << cat) - 1 : diff;
    w.bits(v & ((1 << cat) - 1), cat);
  }
  // AC run-length
  let run = 0;
  for (let i = 1; i < 64; i++) {
    const v = zz[i];
    if (v === 0) {
      run++;
      continue;
    }
    while (run > 15) {
      w.bits(ac.code[0xf0], ac.size[0xf0]);
      run -= 16;
    }
    const c = category(v);
    const sym = (run << 4) | c;
    w.bits(ac.code[sym], ac.size[sym]);
    const bits = v < 0 ? v + (1 << c) - 1 : v;
    w.bits(bits & ((1 << c) - 1), c);
    run = 0;
  }
  if (run > 0) w.bits(ac.code[0x00], ac.size[0x00]); // EOB
  return zz[0];
}

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function rgbToYCbCr(r: number, g: number, b: number): [number, number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
  const cr = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
  return [y, cb, cr];
}

export interface EncodeOptions {
  quality?: number;
}

/** Encode an RGB raster as a baseline JPEG. Quality 1..100 (default 70). */
export function encodeJpeg(img: RasterImage, opts: EncodeOptions = {}): Uint8Array {
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('encodeJpeg needs a positive image size');
  }
  if (data.length !== width * height * 3) throw new Error('encodeJpeg expects RGB data (3 bytes per pixel)');
  const quality = opts.quality ?? 70;
  const qY = quantTable(STD_LUMA_Q, quality);
  const qC = quantTable(STD_CHROMA_Q, quality);
  const w = new ByteWriter();

  // SOI
  w.byte(0xff); w.byte(0xd8);
  // APP0 JFIF
  w.byte(0xff); w.byte(0xe0);
  w.u16(16);
  w.bytes([0x4a, 0x46, 0x49, 0x46, 0x00]); // "JFIF\0"
  w.bytes([1, 1, 0]); // version 1.1, units 0
  w.u16(1); w.u16(1); // density 1x1
  w.bytes([0, 0]); // no thumbnail
  // DQT luma (0) and chroma (1)
  for (const [id, q] of [[0, qY], [1, qC]] as const) {
    w.byte(0xff); w.byte(0xdb);
    w.u16(67);
    w.byte(id);
    w.bytes(q);
  }
  // SOF0
  w.byte(0xff); w.byte(0xc0);
  w.u16(17); // 8 + 3*3
  w.byte(8);
  w.u16(height);
  w.u16(width);
  w.byte(3);
  w.bytes([1, 0x11, 0]); // Y: sampling 1x1, qtable 0
  w.bytes([2, 0x11, 1]); // Cb
  w.bytes([3, 0x11, 1]); // Cr
  // DHT: DC luma (class 0, id 0), AC luma (class 1, id 0), DC chroma (0,1), AC chroma (1,1)
  const dht = (cls: number, id: number, bits: readonly number[], vals: readonly number[]): void => {
    w.byte(0xff); w.byte(0xc4);
    w.u16(2 + 1 + 16 + vals.length);
    w.byte((cls << 4) | id);
    w.bytes(bits);
    w.bytes(vals);
  };
  dht(0, 0, DC_LUMA_BITS, DC_LUMA_VALS);
  dht(1, 0, AC_LUMA_BITS, AC_LUMA_VALS);
  dht(0, 1, DC_CHROMA_BITS, DC_CHROMA_VALS);
  dht(1, 1, AC_CHROMA_BITS, AC_CHROMA_VALS);
  // SOS
  w.byte(0xff); w.byte(0xda);
  w.u16(12);
  w.byte(3);
  w.bytes([1, 0x00]); // Y: DC/AC table 0
  w.bytes([2, 0x11]); // Cb: table 1
  w.bytes([3, 0x11]); // Cr: table 1
  w.bytes([0, 63, 0]); // Ss, Se, Ah/Al

  const blocksX = Math.ceil(width / 8);
  const blocksY = Math.ceil(height / 8);
  let prevY = 0;
  let prevCb = 0;
  let prevCr = 0;
  const sample = (x: number, y: number): [number, number, number] => {
    const cx = Math.min(x, width - 1);
    const cy = Math.min(y, height - 1);
    const i = (cy * width + cx) * 3;
    return rgbToYCbCr(data[i], data[i + 1], data[i + 2]);
  };
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      // Y block
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          block[y * 8 + x] = sample(bx * 8 + x, by * 8 + y)[0] - 128;
        }
      }
      fdct(block);
      prevY = encodeBlock(w, qY, DC_LUMA, AC_LUMA, prevY);
      // Cb block
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          block[y * 8 + x] = sample(bx * 8 + x, by * 8 + y)[1] - 128;
        }
      }
      fdct(block);
      prevCb = encodeBlock(w, qC, DC_CHROMA, AC_CHROMA, prevCb);
      // Cr block
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          block[y * 8 + x] = sample(bx * 8 + x, by * 8 + y)[2] - 128;
        }
      }
      fdct(block);
      prevCr = encodeBlock(w, qC, DC_CHROMA, AC_CHROMA, prevCr);
    }
  }
  w.flushBits();
  // EOI
  w.byte(0xff); w.byte(0xd9);
  return w.finish();
}

/** Convenience: RGB raster from an RGBA buffer (alpha dropped). */
export function fromRgba(rgba: Uint8Array, width: number, height: number): RasterImage {
  if (rgba.length !== width * height * 4) throw new Error('fromRgba expects RGBA data');
  const data = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    data[j] = rgba[i];
    data[j + 1] = rgba[i + 1];
    data[j + 2] = rgba[i + 2];
  }
  return { width, height, data };
}

export function rgb(r: number, g: number, b: number, width: number, height: number): RasterImage {
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) {
    data[i] = clamp8(r);
    data[i + 1] = clamp8(g);
    data[i + 2] = clamp8(b);
  }
  return { width, height, data };
}
