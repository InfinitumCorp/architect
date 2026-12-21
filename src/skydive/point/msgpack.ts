/**
 * Minimal, strict MessagePack codec for the Dexter wire format (protocol 106).
 * No external dependency. Only the types the wire protocol uses are encoded;
 * the decoder accepts every standard family but refuses trailing bytes and
 * non-string map keys (the Python original uses msgpack.unpackb with
 * raw=False, strict_map_key=True).
 */

export class MsgpackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MsgpackError';
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

class Writer {
  private buf: Uint8Array;
  private len = 0;
  constructor(size = 256) { this.buf = new Uint8Array(size); }
  private ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  u8(v: number): void { this.ensure(1); this.buf[this.len++] = v & 0xff; }
  bytes(b: Uint8Array): void { this.ensure(b.length); this.buf.set(b, this.len); this.len += b.length; }
  u16(v: number): void { this.u8(v >>> 8); this.u8(v); }
  u32(v: number): void { this.u16(v >>> 16); this.u16(v); }
  u64(v: bigint): void {
    for (let i = 7; i >= 0; i--) this.u8(Number((v >> BigInt(8 * i)) & 0xffn));
  }
  f64(v: number): void {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, false);
    this.bytes(new Uint8Array(b));
  }
  finish(): Uint8Array { return this.buf.slice(0, this.len); }
}

function writeValue(w: Writer, value: unknown): void {
  if (value === null || value === undefined) { w.u8(0xc0); return; }
  if (value === true) { w.u8(0xc3); return; }
  if (value === false) { w.u8(0xc2); return; }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      if (value >= 0 && value <= 0x7f) w.u8(value);
      else if (value >= -32 && value < 0) w.u8(0x100 + value);
      else if (value >= 0 && value <= 0xff) { w.u8(0xcc); w.u8(value); }
      else if (value >= 0 && value <= 0xffff) { w.u8(0xcd); w.u16(value); }
      else if (value >= 0 && value <= 0xffffffff) { w.u8(0xce); w.u32(value); }
      else if (value < 0 && value >= -128) { w.u8(0xd0); w.u8(value); }
      else if (value < 0 && value >= -32768) { w.u8(0xd1); w.u16(value & 0xffff); }
      else if (value < 0 && value >= -2147483648) { w.u8(0xd2); w.u32(value >>> 0); }
      else if (value >= 0) { w.u8(0xcf); w.u64(BigInt(value)); }
      else { w.u8(0xd3); w.u64(BigInt.asUintN(64, BigInt(value))); }
    } else {
      w.u8(0xcb);
      w.f64(value);
    }
    return;
  }
  if (typeof value === 'bigint') {
    if (value >= 0n) { w.u8(0xcf); w.u64(value); }
    else { w.u8(0xd3); w.u64(BigInt.asUintN(64, value)); }
    return;
  }
  if (typeof value === 'string') {
    const b = textEncoder.encode(value);
    const n = b.length;
    if (n < 32) w.u8(0xa0 | n);
    else if (n <= 0xff) { w.u8(0xd9); w.u8(n); }
    else if (n <= 0xffff) { w.u8(0xda); w.u16(n); }
    else { w.u8(0xdb); w.u32(n); }
    w.bytes(b);
    return;
  }
  if (value instanceof Uint8Array) {
    const n = value.length;
    if (n <= 0xff) { w.u8(0xc4); w.u8(n); }
    else if (n <= 0xffff) { w.u8(0xc5); w.u16(n); }
    else { w.u8(0xc6); w.u32(n); }
    w.bytes(value);
    return;
  }
  if (Array.isArray(value)) {
    const n = value.length;
    if (n < 16) w.u8(0x90 | n);
    else if (n <= 0xffff) { w.u8(0xdc); w.u16(n); }
    else { w.u8(0xdd); w.u32(n); }
    for (const v of value) writeValue(w, v);
    return;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    const n = entries.length;
    if (n < 16) w.u8(0x80 | n);
    else if (n <= 0xffff) { w.u8(0xde); w.u16(n); }
    else { w.u8(0xdf); w.u32(n); }
    for (const [k, v] of entries) { writeValue(w, k); writeValue(w, v); }
    return;
  }
  throw new MsgpackError(`cannot pack value of type ${typeof value}`);
}

export function pack(value: unknown): Uint8Array {
  const w = new Writer();
  writeValue(w, value);
  return w.finish();
}

class Reader {
  pos = 0;
  private view: DataView;
  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  get remaining(): number { return this.buf.length - this.pos; }
  u8(): number { if (this.remaining < 1) throw new MsgpackError('truncated msgpack'); return this.buf[this.pos++]; }
  u16(): number { if (this.remaining < 2) throw new MsgpackError('truncated msgpack'); const v = this.view.getUint16(this.pos); this.pos += 2; return v; }
  u32(): number { if (this.remaining < 4) throw new MsgpackError('truncated msgpack'); const v = this.view.getUint32(this.pos); this.pos += 4; return v; }
  i8(): number { if (this.remaining < 1) throw new MsgpackError('truncated msgpack'); const v = this.view.getInt8(this.pos); this.pos += 1; return v; }
  i16(): number { if (this.remaining < 2) throw new MsgpackError('truncated msgpack'); const v = this.view.getInt16(this.pos); this.pos += 2; return v; }
  i32(): number { if (this.remaining < 4) throw new MsgpackError('truncated msgpack'); const v = this.view.getInt32(this.pos); this.pos += 4; return v; }
  u64(): number { if (this.remaining < 8) throw new MsgpackError('truncated msgpack'); const v = this.view.getBigUint64(this.pos); this.pos += 8; return Number(v); }
  i64(): number { if (this.remaining < 8) throw new MsgpackError('truncated msgpack'); const v = this.view.getBigInt64(this.pos); this.pos += 8; return Number(v); }
  f32(): number { if (this.remaining < 4) throw new MsgpackError('truncated msgpack'); const v = this.view.getFloat32(this.pos); this.pos += 4; return v; }
  f64(): number { if (this.remaining < 8) throw new MsgpackError('truncated msgpack'); const v = this.view.getFloat64(this.pos); this.pos += 8; return v; }
  take(n: number): Uint8Array {
    if (n < 0 || this.remaining < n) throw new MsgpackError('truncated msgpack');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  str(n: number): string {
    const b = this.take(n);
    try { return textDecoder.decode(b); } catch { throw new MsgpackError('invalid utf-8 string'); }
  }
}

function readValue(r: Reader, depth: number): unknown {
  if (depth > 64) throw new MsgpackError('msgpack nested too deeply');
  const b = r.u8();
  if (b <= 0x7f) return b;
  if (b >= 0xe0) return b - 0x100;
  if ((b & 0xe0) === 0xa0) return r.str(b & 0x1f);
  if ((b & 0xf0) === 0x90) return readArray(r, b & 0x0f, depth);
  if ((b & 0xf0) === 0x80) return readMap(r, b & 0x0f, depth);
  switch (b) {
    case 0xc0: return null;
    case 0xc2: return false;
    case 0xc3: return true;
    case 0xc4: return r.take(r.u8()).slice();
    case 0xc5: return r.take(r.u16()).slice();
    case 0xc6: return r.take(r.u32()).slice();
    case 0xca: return r.f32();
    case 0xcb: return r.f64();
    case 0xcc: return r.u8();
    case 0xcd: return r.u16();
    case 0xce: return r.u32();
    case 0xcf: return r.u64();
    case 0xd0: return r.i8();
    case 0xd1: return r.i16();
    case 0xd2: return r.i32();
    case 0xd3: return r.i64();
    case 0xd9: return r.str(r.u8());
    case 0xda: return r.str(r.u16());
    case 0xdb: return r.str(r.u32());
    case 0xdc: return readArray(r, r.u16(), depth);
    case 0xdd: return readArray(r, r.u32(), depth);
    case 0xde: return readMap(r, r.u16(), depth);
    case 0xdf: return readMap(r, r.u32(), depth);
    default:
      throw new MsgpackError(`unsupported msgpack tag 0x${b.toString(16)}`);
  }
}

function readArray(r: Reader, n: number, depth: number): unknown[] {
  if (n > 1_000_000) throw new MsgpackError('msgpack array too large');
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) out.push(readValue(r, depth + 1));
  return out;
}

function readMap(r: Reader, n: number, depth: number): Record<string, unknown> {
  if (n > 1_000_000) throw new MsgpackError('msgpack map too large');
  const out: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    const k = readValue(r, depth + 1);
    if (typeof k !== 'string') throw new MsgpackError('map key is not a string');
    if (Object.prototype.hasOwnProperty.call(out, k)) throw new MsgpackError('duplicate map key');
    out[k] = readValue(r, depth + 1);
  }
  return out;
}

/** Strict decode of one complete msgpack value. Throws MsgpackError. */
export function unpack(data: Uint8Array): unknown {
  const r = new Reader(data);
  const value = readValue(r, 0);
  if (r.remaining !== 0) throw new MsgpackError('trailing bytes after msgpack value');
  return value;
}
