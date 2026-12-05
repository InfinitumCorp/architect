import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  seal, open, sealFile, openFile, xtsCrypt, tweak, setMasterKey, subkey, isEnvelope,
} from "../src/inf512/index.js";
import { MemoryStore } from "../src/memory.js";
import { RunStore } from "../src/store.js";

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
  it("store: encrypts at rest and migrates plaintext without loss", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "inf5-"));
    const m1 = new MemoryStore(dir);
    await m1.remember({ text: "plain secret" });
    const file = path.join(dir, "memory", "facts.json");
    expect((await readFile(file, "utf8"))).toContain("plain secret");
    setMasterKey(M);
    const m2 = new MemoryStore(dir);
    expect((await m2.all("local")).map((f) => f.text)).toContain("plain secret"); // legacy plaintext still reads
    await m2.remember({ text: "second" }); // rewrite migrates to inf512-v1
    const raw = await readFile(file);
    expect(isEnvelope(raw)).toBe(true);
    expect(raw.toString("latin1")).not.toContain("plain secret");
    const m3 = new MemoryStore(dir);
    expect((await m3.all("local")).map((f) => f.text).sort()).toEqual(["plain secret", "second"]);
    expect(() => open(randomBytes(64), raw, { purpose: "memory" })).toThrow();
  });
  it("run store: run, events and evidence are sealed and readable back", async () => {
    setMasterKey(M);
    const dir = await mkdtemp(path.join(tmpdir(), "inf5r-"));
    const s = new RunStore(dir);
    const run = { id: "run_abc", createdAt: new Date().toISOString(), status: "done", score: { goal: "TOPSECRET" } } as any;
    await s.save(run);
    await s.appendEvent({ runId: "run_abc", type: "x", data: { v: "EVSECRET" }, at: "t" });
    await s.putFile("run_abc", "e/shot.png", Buffer.from("PNGSECRET"));
    for (const f of ["run.json", "events.jsonl", "e/shot.png"]) {
      expect((await readFile(path.join(s.runDir("run_abc"), f))).toString("latin1")).not.toMatch(/SECRET/);
    }
    expect((await s.load("run_abc")).score.goal).toBe("TOPSECRET");
    expect((await s.events("run_abc"))[0].data.v).toBe("EVSECRET");
    expect(Buffer.from(await s.getFile("run_abc", "e/shot.png")).toString()).toBe("PNGSECRET");
    // legacy plaintext still reads
    await writeFile(path.join(s.runDir("run_abc"), "old.txt"), "legacy");
    expect(Buffer.from(await s.getFile("run_abc", "old.txt")).toString()).toBe("legacy");
  });
});
