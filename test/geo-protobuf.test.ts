import { describe, expect, it } from "vitest";
import {
  encodeBytesField, encodeStringField, encodeVarint, encodeVarintField,
  fieldMessages, fieldString, fieldVarint, readMessage,
} from "../src/geo/protobuf.js";

const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));

describe("geo protobuf codec", () => {
  it("encodes varints, including multi-byte and large values", () => {
    expect([...encodeVarint(0)]).toEqual([0]);
    expect([...encodeVarint(127)]).toEqual([0x7f]);
    expect([...encodeVarint(128)]).toEqual([0x80, 0x01]);
    expect([...encodeVarint(300)]).toEqual([0xac, 0x02]);
    const big = 2 ** 40 + 5;
    expect(fieldVarint(readMessage(encodeVarintField(1, big)), 1)).toBe(big);
  });

  it("rejects negative and non-finite varints", () => {
    expect(() => encodeVarint(-1)).toThrow();
    expect(() => encodeVarint(NaN)).toThrow();
    expect(() => encodeVarint(Infinity)).toThrow();
  });

  it("round-trips string, varint and nested message fields", () => {
    const inner = cat(encodeStringField(1, "CN"), encodeVarintField(2, 42));
    const msg = cat(encodeStringField(1, "héllo"), encodeBytesField(2, inner), encodeBytesField(2, inner));
    const fields = readMessage(msg);
    expect(fieldString(fields, 1)).toBe("héllo");
    const subs = fieldMessages(fields, 2);
    expect(subs).toHaveLength(2);
    const sub = readMessage(subs[0]!);
    expect(fieldString(sub, 1)).toBe("CN");
    expect(fieldVarint(sub, 2)).toBe(42);
  });

  it("returns undefined / empty for missing or wrong-wire fields", () => {
    const fields = readMessage(cat(encodeVarintField(1, 7), encodeStringField(2, "x")));
    expect(fieldString(fields, 1)).toBeUndefined();
    expect(fieldVarint(fields, 2)).toBeUndefined();
    expect(fieldString(fields, 9)).toBeUndefined();
    expect(fieldMessages(fields, 1)).toEqual([]);
  });

  it("skips fixed32/fixed64 fields", () => {
    const f64 = Uint8Array.from([(3 << 3) | 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    const f32 = Uint8Array.from([(4 << 3) | 5, 0, 0, 0, 0]);
    const fields = readMessage(cat(f64, f32, encodeVarintField(1, 9)));
    expect(fields).toHaveLength(1);
    expect(fieldVarint(fields, 1)).toBe(9);
  });

  it("throws on truncated or unsupported input", () => {
    expect(() => readMessage(Uint8Array.from([0x80]))).toThrow(/varint/);
    expect(() => readMessage(Uint8Array.from([(1 << 3) | 2, 5, 1, 2]))).toThrow(/length/);
    expect(() => readMessage(Uint8Array.from([(1 << 3) | 1, 0, 0]))).toThrow(/fixed64/);
    expect(() => readMessage(Uint8Array.from([(1 << 3) | 5, 0]))).toThrow(/fixed32/);
    expect(() => readMessage(Uint8Array.from([(1 << 3) | 3]))).toThrow(/wire type 3/);
  });

  it("honours start/end bounds", () => {
    const a = encodeVarintField(1, 1);
    const b = encodeVarintField(2, 2);
    const buf = cat(a, b);
    const fields = readMessage(buf, a.length, buf.length);
    expect(fields.map((f) => f.field)).toEqual([2]);
    expect(() => readMessage(buf, 0, a.length - 1)).toThrow();
  });

  it("accepts 10-byte varints (negative int64) but rejects longer ones", () => {
    const neg = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
    const fields = readMessage(Uint8Array.from([1 << 3, ...neg, (2 << 3) | 0, 7]));
    expect(fields.map((f) => f.field)).toEqual([1, 2]);
    expect(fieldVarint(fields, 2)).toBe(7);
    const tooLong = Array(11).fill(0xff);
    expect(() => readMessage(Uint8Array.from([1 << 3, ...tooLong, 1]))).toThrow(/varint/);
  });
});
