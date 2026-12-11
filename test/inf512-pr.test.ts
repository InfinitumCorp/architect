import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  seal, open, sealFile, openFile, xtsCrypt, tweak, setMasterKey, subkey, isEnvelope,
} from "../src/inf512/index.js";

const M = randomBytes(64);
const ctx = { purpose: "t", id: "1" };
afterEach(() => setMasterKey(undefined));

describe("inf512-v1", () => {
  it("IEEE 1619 AES-256-XTS known answer (vector 10, first block)", () => {
    const key = Buffer.from("2718281828459045235360287471352662497757247093699959574966967627" +
      "3141592653589793238462643383279502884197169399375105820974944592", "hex");
    const pt = Buffer.from(Array.from({ length: 512 }, (_, i) => i & 255));
    const tw = Buffer.alloc(16); tw[0] = 0xff;
    const ct = xtsCrypt(key, tw, pt, true);
    expect(ct.subarray(0, 16).toString("hex")).toBe("1c3b3a102f770386e4836c99e370cf9b");
    expect(xtsCrypt(key, tw, ct, false).equals(pt)).toBe(true);
  });
  it("GCM round trip, tamper, wrong key, wrong context", () => {
    const e = seal(M, Buffer.from("hello"), ctx);
    expect(open(M, e, ctx).toString()).toBe("hello");
    const bad = Buffer.from(e); bad[bad.length - 20] ^= 1;
    expect(() => open(M, bad, ctx)).toThrow();
    expect(() => open(randomBytes(64), e, ctx)).toThrow();
    expect(() => open(M, e, { purpose: "other", id: "1" })).toThrow();
    expect(() => seal(randomBytes(32), Buffer.from("x"), ctx)).toThrow(/64 bytes/);
  });
  it("nonces and salts are unique", () => {
    const a = seal(M, Buffer.from("x"), ctx), b = seal(M, Buffer.from("x"), ctx);
    expect(a.equals(b)).toBe(false);
    expect(subkey(M, randomBytes(32), ctx, 64).equals(subkey(M, randomBytes(32), ctx, 64))).toBe(false);
  });
  it("XTS file round trip across sizes, tamper and wrong key fail", () => {
    for (const n of [0, 1, 15, 16, 4095, 4096, 4097, 20000]) {
      const p = randomBytes(n);
      const e = sealFile(M, p, ctx);
      expect(openFile(M, e, ctx).equals(p)).toBe(true);
    }
    const e = sealFile(M, randomBytes(9000), ctx);
    for (const pos of [10, 60, 5000, e.length - 1]) {
      const bad = Buffer.from(e); bad[pos] ^= 4;
      expect(() => openFile(M, bad, ctx)).toThrow(/authentication|not an inf512/);
    }
    expect(() => openFile(randomBytes(64), e, ctx)).toThrow();
  });
  it("XTS rejects equal key halves and distinct sectors get distinct tweaks", () => {
    const h = randomBytes(32);
    expect(() => xtsCrypt(Buffer.concat([h, h]), tweak(0), randomBytes(32), true)).toThrow(/differ/);
    expect(tweak(1).equals(tweak(2))).toBe(false);
    const same = Buffer.alloc(8192, 7);
    const e = sealFile(M, same, ctx);
    expect(e.subarray(6 + 32 + 8, 6 + 32 + 8 + 4096).equals(e.subarray(6 + 32 + 8 + 4096, 6 + 32 + 8 + 8192))).toBe(false);
  });
});
