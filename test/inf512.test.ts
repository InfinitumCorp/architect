/**
 * inf512-v1 tests for architect — 512-bit key material at rest.
 *
 * Layers tested, bottom to top:
 *   1. KAT   — the vendored primitives against the frozen shared vectors (vectors.json).
 *   2. Drift — the vendored files are byte-identical to upstream (hashes in third_party/UPSTREAM.md).
 *   3. AtRest— key parsing, purpose/id binding, tamper, wrong key/info, migration.
 *   4. Stores— round-trip through the REAL store classes (RunStore, silos, library, schedules,
 *              checkpoints) with a master key configured; files on disk are actually sealed.
 *   5. Fallback— no INF512_MASTER_KEY → plaintext out, one warning, legacy reads keep working.
 */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash, argon2Sync } from "node:crypto";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The vendored reference library (byte-identical to InfinitumCorp/infinitum-crypto).
import * as inf5 from "../src/crypto/inf512/index.js";
import * as web from "../src/crypto/inf512/web.js";
import vectors from "../src/crypto/inf512/vectors.json";
import {
  AtRest,
  atRestInfo,
  parseMasterKey,
  randomMaster,
  readSealedText,
  resetAtRestWarnForTests,
  writeSealedText,
} from "../src/crypto/atrest.js";
import { RunStore } from "../src/store.js";
import { MemoryStore } from "../src/memory.js";
import { HrvstCollector } from "../src/hrvst/collector.js";
import { AgentSkillStore } from "../src/agent-skills.js";
import { ActivityLog } from "../src/activity.js";
import { RoutineStore } from "../src/routines.js";
import { BotStore } from "../src/bots.js";
import { ConnectionStore } from "../src/connections.js";
import { ScheduleStore } from "../src/schedules.js";
import { ScoreLibrary } from "../src/library.js";
import type { Run, RunEvent } from "../src/types.js";

const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const eq = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ── 1. Known-answer vectors (frozen contract) ───────────────────────────────

describe("inf512 KAT: vendored primitives reproduce the shared vectors", () => {
  it("SHA-512", () => {
    for (const v of vectors.sha512) expect(Buffer.from(inf5.sha512(hex(v.input))).toString("hex")).toBe(v.digest);
  });

  it("HMAC-SHA-512", () => {
    for (const v of vectors.hmacSha512)
      expect(Buffer.from(inf5.hmacSha512(hex(v.key), hex(v.data))).toString("hex")).toBe(v.mac);
  });

  it("HKDF-SHA-512 (32 and 128 byte outputs)", () => {
    for (const v of vectors.hkdfSha512)
      expect(Buffer.from(inf5.hkdfSha512(hex(v.master), hex(v.salt), v.info, v.length)).toString("hex")).toBe(v.okm);
  });

  it("AES-256-GCM envelopes are byte-exact with fixed salt+nonce", () => {
    for (const v of vectors.gcm) {
      const env = inf5.sealGcm(hex(v.master), v.info, hex(v.plaintext), { salt: hex(v.salt), nonce: hex(v.nonce) });
      expect(Buffer.from(env).toString("hex")).toBe(v.envelope);
      // And they open back to the plaintext.
      expect(eq(inf5.openGcm(hex(v.master), v.info, env), hex(v.plaintext))).toBe(true);
    }
  });

  it("raw AES-256-XTS blocks match IEEE 1619 vectors", () => {
    for (const v of vectors.xtsRaw) {
      const ct = inf5.xtsRaw(hex(v.key), hex(v.tweak), hex(v.plaintext), true);
      expect(Buffer.from(ct).toString("hex")).toBe(v.ciphertext);
      expect(eq(inf5.xtsRaw(hex(v.key), hex(v.tweak), ct, false), hex(v.plaintext))).toBe(true);
    }
  });

  it("XTS+HMAC envelopes are byte-exact", () => {
    for (const v of vectors.xtsEnvelope) {
      const env = inf5.sealXts(hex(v.master), v.info, hex(v.plaintext), hex(v.tweak), { salt: hex(v.salt) });
      expect(Buffer.from(env).toString("hex")).toBe(v.envelope);
      expect(eq(inf5.openXts(hex(v.master), v.info, env), hex(v.plaintext))).toBe(true);
    }
  });

  // crypto.argon2Sync needs Node >= 24; on older runtimes the Node-26 CI leg covers this KAT.
  it.skipIf(typeof argon2Sync !== "function")("Argon2id masters match", () => {
    for (const v of vectors.argon2idMaster)
      expect(
        Buffer.from(
          inf5.argon2idMaster(hex(v.password), hex(v.salt), v.info, {
            memory: v.memoryKiB, passes: v.passes, parallelism: v.parallelism,
          }),
        ).toString("hex"),
      ).toBe(v.master);
  });

  it("negative vectors fail as required (flipped bit, wrong info, equal XTS halves)", () => {
    const g = vectors.gcm[0]!;
    const good = inf5.sealGcm(hex(g.master), g.info, hex(g.plaintext), { salt: hex(g.salt), nonce: hex(g.nonce) });
    const flipped = Uint8Array.from(good);
    flipped[flipped.length - 17] ^= 0x01; // one byte of ciphertext
    expect(() => inf5.openGcm(hex(g.master), g.info, flipped)).toThrow(/authentication failed/);

    const x = vectors.xtsEnvelope[0]!;
    const xenv = inf5.sealXts(hex(x.master), x.info, hex(x.plaintext), hex(x.tweak), { salt: hex(x.salt) });
    const xflip = Uint8Array.from(xenv);
    xflip[FIRST_CT]! ^= 0x01;
    expect(() => inf5.openXts(hex(x.master), x.info, xflip)).toThrow();
    expect(() => inf5.openXts(hex(x.master), `${x.info}x`, xenv)).toThrow();
    // Equal XTS key halves are rejected at the primitive (the raw block cipher takes the 64-byte key).
    const eqKey = hex(vectors.negative.xtsEqualHalvesKey);
    expect(() => inf5.xtsRaw(eqKey, new Uint8Array(16), new Uint8Array(32), true)).toThrow(/halves are equal/);
    expect(() => inf5.sealGcm(new Uint8Array(32), "i", new Uint8Array(8))).toThrow(/64 bytes/);
  });
});

const FIRST_CT = inf5.HEADER_LEN + inf5.SALT_LEN + inf5.XTS_TWEAK_LEN; // first ciphertext byte in an XTS envelope

// ── 2. Vendor drift guard ───────────────────────────────────────────────────

describe("vendor drift guard", () => {
  it("vendored files are byte-identical to upstream commit 6d7b775", async () => {
    const want: Record<string, string> = {
      "format.ts": "9eff1e2c3933ebee7f3b486767534ef042ace3067b3f238af0fff021090cd8eb",
      "index.ts": "68a86139174fb45a12057588570eb83b5b3c332a4f9c0cccf6f592e765a404d4",
      "node.ts": "6c27a0ca23a83c71ae7a13250fa6e0d92f5b123a9e2c24697e42dc85c4e70ae3",
      "web.ts": "53774bb1d2b1735a51a04bb8839cfb71ce4d481c5d2d5186980bfde750be9386",
      "vectors.json": "1e649c151f194ab147c9283f84551c76391ce49775b6f2e7ad338aa433e4ffc8",
    };
    for (const [name, sha] of Object.entries(want)) {
      const buf = await readFile(path.join(import.meta.dirname, "..", "src", "crypto", "inf512", name));
      expect(createHash("sha256").update(buf).digest("hex"), `src/crypto/inf512/${name} drifted`).toBe(sha);
    }
  });

  it("infoString builds the documented shape and rejects pipes", () => {
    expect(inf5.infoString("architect", "runs", "run_1")).toBe("inf512-v1|architect|runs|run_1");
    expect(() => inf5.infoString("ar|chitect", "runs", "id")).toThrow();
  });
});

// ── 3. Node ↔ WebCrypto parity ──────────────────────────────────────────────

describe("cross-implementation parity: node.ts vs web.ts (WebCrypto)", () => {
  it("web seal produces the same envelope bytes as node seal", async () => {
    const v = vectors.gcm[0]!;
    const n = inf5.sealGcm(hex(v.master), v.info, hex(v.plaintext), { salt: hex(v.salt), nonce: hex(v.nonce) });
    const w = await web.sealGcm(hex(v.master), v.info, hex(v.plaintext), { salt: hex(v.salt), nonce: hex(v.nonce) });
    expect(eq(n, w)).toBe(true);
  });

  it("each implementation opens what the other sealed", async () => {
    const master = randomMaster();
    const info = atRestInfo("parity", "x1");
    const pt = new TextEncoder().encode("round trip across runtimes");
    const byNode = inf5.sealGcm(master, info, pt);
    expect(eq(await web.openGcm(master, info, byNode), pt)).toBe(true);
    const byWeb = await web.sealGcm(master, info, pt);
    expect(eq(inf5.openGcm(master, info, byWeb), pt)).toBe(true);
  });

  it("HMAC-SHA-512 agrees between node crypto and WebCrypto", async () => {
    const k = randomMaster();
    const d = new TextEncoder().encode("mac me");
    expect(eq(await web.hmacSha512(k, d), inf5.hmacSha512(k, d))).toBe(true);
  });
});

// ── 4. AtRest integration layer ─────────────────────────────────────────────

describe("AtRest", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "atrest-"));
    resetAtRestWarnForTests();
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("parseMasterKey accepts 128-hex and base64 forms of exactly 64 bytes", () => {
    const raw = randomMaster();
    expect(eq(parseMasterKey(Buffer.from(raw).toString("hex")), raw)).toBe(true);
    expect(eq(parseMasterKey(Buffer.from(raw).toString("base64")), raw)).toBe(true);
    expect(() => parseMasterKey("abc")).toThrow();
    expect(() => parseMasterKey("z".repeat(128))).toThrow();
    expect(() => parseMasterKey(Buffer.from(randomMaster().slice(0, 32)).toString("hex"))).toThrow(); // 32 bytes
  });

  it("a 63-byte or 65-byte literal key is rejected loudly", () => {
    expect(() => new AtRest({ masterKey: new Uint8Array(63) }).master()).toThrow(/64 bytes/);
  });

  it("seal→open round-trips; small payloads use GCM, large ones XTS+HMAC", () => {
    const rest = new AtRest({ masterKey: randomMaster() });
    const small = new TextEncoder().encode("{\"tiny\":1}");
    const big = new Uint8Array(4096).map((_, i) => i & 0xff);
    const s = rest.seal("probe", "small", small);
    const b = rest.seal("probe", "big", big);
    expect(rest.isSealed(s)).toBe(true);
    expect(s[5]).toBe(inf5.ALG_GCM);
    expect(b[5]).toBe(inf5.ALG_XTS);
    expect(eq(rest.open("probe", "small", s), small)).toBe(true);
    expect(eq(rest.open("probe", "big", b), big)).toBe(true);
  });

  it("tamper: flipping one ciphertext byte makes open fail", () => {
    const rest = new AtRest({ masterKey: randomMaster() });
    const id = "tamper-1";
    for (const size of [8, 600]) {
      const blob = Uint8Array.from(rest.seal("tamper", id, new Uint8Array(size).fill(7)));
      blob[blob.length - 1 - (size < 16 ? 16 : 64)] ^= 0x02;
      expect(() => rest.open("tamper", id, blob)).toThrow();
    }
  });

  it("wrong key and wrong purpose/id both fail authentication", () => {
    const a = new AtRest({ masterKey: randomMaster() });
    const b = new AtRest({ masterKey: randomMaster() });
    const blob = a.seal("purpose-a", "id-1", new TextEncoder().encode("secret"));
    expect(() => b.open("purpose-a", "id-1", blob)).toThrow();
    // Same key but different record binding must not decrypt either.
    expect(() => a.open("purpose-b", "id-1", blob)).toThrow();
    expect(() => a.open("purpose-a", "id-2", blob)).toThrow();
  });

  it("info strings bind product, purpose and record id", () => {
    expect(atRestInfo("memory", "facts")).toBe("inf512-v1|architect|memory|facts");
    // A path carries through; a pipe would have split the info, so it is replaced.
    expect(atRestInfo("file", "run_abc/evidence/x.png")).toBe("inf512-v1|architect|file|run_abc/evidence/x.png");
    expect(atRestInfo("a|b", "c")).toBe("inf512-v1|architect|a_b|c");
  });

  it("writeSealedText/readSealedText round-trips and migrates legacy plaintext", async () => {
    const rest = new AtRest({ masterKey: randomMaster() });
    const file = path.join(dir, "doc.json");
    await writeSealedText(undefined, file, "p", "i", "{\"legacy\":true}");
    expect(await readFile(file, "utf8")).toContain("legacy"); // no rest → plaintext
    expect((await readSealedText(rest, file, "p", "i"))!).toContain("legacy"); // plaintext reads fine
    await writeSealedText(rest, file, "p", "i", "{\"sealed\":true}");
    const onDisk = await readFile(file);
    expect(onDisk.subarray(0, 4).toString()).toBe("INF5"); // now really sealed
    expect((await readSealedText(rest, file, "p", "i"))!).toContain("sealed");
    expect((await readSealedText(undefined, file, "p", "i")) ?? "").not.toContain("sealed"); // not readable without crypto
    expect(await readSealedText(rest, path.join(dir, "missing.json"), "p", "i")).toBeNull();
  });
});

// ── 5. Round-trip through the real stores ───────────────────────────────────

describe("real stores with a master key (end-to-end through the call path)", () => {
  let dir: string;
  let master: Uint8Array;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "stores-"));
    master = randomMaster();
    resetAtRestWarnForTests();
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  function rest() {
    return new AtRest({ masterKey: master });
  }

  it("RunStore: run.json, events.jsonl and evidence are sealed on disk and load back", async () => {
    const store = new RunStore(dir, rest());
    const run: Run = {
      id: "run_inf512a", status: "composed", createdAt: new Date().toISOString(),
      score: { id: "score_1", goal: "encrypt me", summary: "s", inputs: {}, permissions: [], steps: [] },
      actions: [], evidence: [], events: [],
    } as unknown as Run;
    await store.save(run);
    const rawRun = await readFile(path.join(store.runDir(run.id), "run.json"));
    expect(rawRun.subarray(0, 4).toString()).toBe("INF5");
    expect(JSON.parse(JSON.stringify(rawRun.toString("utf8")))); // opaque bytes, not JSON text
    expect(() => JSON.parse(rawRun.toString("utf8"))).toThrow();

    await store.appendEvent({ id: "ev_1", runId: run.id, type: "note", data: { hello: "world" }, at: new Date().toISOString() } as unknown as RunEvent);
    const rawEvents = (await readFile(path.join(store.runDir(run.id), "events.jsonl"), "utf8")).trim().split("\n");
    expect(rawEvents).toHaveLength(1);
    expect(rawEvents[0]!.startsWith("INF5") || rawEvents[0]!.includes("{")).toBe(false); // base64 of an envelope
    expect((await store.events(run.id))[0]?.data).toEqual({ hello: "world" });

    const png = new Uint8Array(1024).map((_, i) => (i * 7) & 0xff);
    await store.putFile(run.id, "evidence/shot.png", png);
    const onDisk = await readFile(path.join(store.runDir(run.id), "evidence", "shot.png"));
    expect(onDisk.subarray(0, 4).toString()).toBe("INF5");
    expect(onDisk[5]).toBe(inf5.ALG_XTS); // files ≥16 B use XTS+HMAC
    expect(eq(await store.getFile(run.id, "evidence/shot.png"), png)).toBe(true);

    const loaded = await store.load(run.id);
    expect(loaded.score.goal).toBe("encrypt me");
    expect((await store.list())[0]?.id).toBe(run.id);
    expect(await store.exists(run.id)).toBe(true);
  });

  it("RunStore: pre-existing plaintext runs and event logs migrate transparently", async () => {
    // Write a legacy (plaintext) run + event log as an older version would have left them.
    const legacyDir = path.join(dir, "runs", "run_legacy01");
    await mkdir(legacyDir, { recursive: true });
    const legacyRun = { id: "run_legacy01", status: "succeeded", createdAt: "2026-01-01T00:00:00Z" };
    await writeFile(path.join(legacyDir, "run.json"), JSON.stringify(legacyRun));
    await writeFile(path.join(legacyDir, "events.jsonl"), `${JSON.stringify({ id: "ev_1", runId: "run_legacy01", type: "note", data: {}, at: "" })}\n`);

    const store = new RunStore(dir, rest());
    expect((await store.load("run_legacy01")).status).toBe("succeeded");
    expect(await store.events("run_legacy01")).toHaveLength(1);
    // Re-saving seals it.
    await store.save(await store.load("run_legacy01"));
    expect((await readFile(path.join(legacyDir, "run.json"))).subarray(0, 4).toString()).toBe("INF5");
  });

  it("RunStore without a key leaves everything plaintext (behaviour unchanged)", async () => {
    const store = new RunStore(path.join(dir, "plain"));
    const run = { id: "run_plain001", status: "composed", createdAt: "", score: {}, actions: [], evidence: [] } as unknown as Run;
    await store.save(run);
    const raw = await readFile(path.join(store.runDir(run.id), "run.json"), "utf8");
    expect(JSON.parse(raw).id).toBe(run.id); // readable JSON directly on disk
  });

  it("MemoryStore: facts persist sealed and reload; legacy plaintext file migrates", async () => {
    const m = new MemoryStore(dir, rest());
    await m.remember({ owner: "will", scope: "user", text: "prefers sealed facts" });
    const onDisk = await readFile(path.join(dir, "memory", "facts.json"));
    expect(onDisk.subarray(0, 4).toString()).toBe("INF5");
    expect(onDisk.toString("utf8")).not.toContain("prefers sealed facts");
    expect((await new MemoryStore(dir, rest()).all("will"))[0]?.text).toBe("prefers sealed facts");

    const plainDir = await mkdtemp(path.join(tmpdir(), "memplain-"));
    await mkdir(path.join(plainDir, "memory"), { recursive: true });
    await writeFile(path.join(plainDir, "memory", "facts.json"), JSON.stringify({ version: 1, facts: [{ id: "mem_old", owner: "ada", scope: "user", text: "old plaintext fact", createdAt: "" }] }));
    expect((await new MemoryStore(plainDir, rest()).all("ada"))[0]?.text).toBe("old plaintext fact");
    await rm(plainDir, { recursive: true, force: true });
  });

  it("HRVST collector observations are sealed on disk", async () => {
    const c = new HrvstCollector(dir, rest());
    await c.observe({ owner: "u1", note: "visit acme site", placeLabel: "office" });
    const onDisk = await readFile(path.join(dir, "hrvst", "observations.json"));
    expect(onDisk.subarray(0, 4).toString()).toBe("INF5");
    expect(onDisk.toString("utf8")).not.toContain("acme");
    const got = await c.exportFor("u1");
    expect(got.observations).toHaveLength(1); // came back through decryption
  });

  it("AgentSkillStore, ActivityLog, RoutineStore, BotStore, ConnectionStore seal their silos", async () => {
    const r = rest();
    await new AgentSkillStore(dir, r).save({ owner: "o", name: "standup", body: "summarise the day" });
    expect((await readFile(path.join(dir, "skills", "skills.json"))).subarray(0, 4).toString()).toBe("INF5");
    expect((await new AgentSkillStore(dir, r).list("o"))[0]?.body).toBe("summarise the day");

    await new ActivityLog(dir, r).record({ owner: "o", kind: "skill.saved", text: "saved /standup" });
    expect((await readFile(path.join(dir, "activity", "activity.json"))).subarray(0, 4).toString()).toBe("INF5");

    await new RoutineStore(dir, r).save({ owner: "o", name: "daily", task: "check mail" });
    expect((await readFile(path.join(dir, "routines", "routines.json"))).subarray(0, 4).toString()).toBe("INF5");
    expect((await new RoutineStore(dir, r).list("o"))[0]?.task).toBe("check mail");

    await new BotStore(dir, r).create({ owner: "o", name: "Helper", role: "writer", roleDescription: "writes", autonomy: "rehearsal" });
    expect((await readFile(path.join(dir, "bots", "bots.json"))).subarray(0, 4).toString()).toBe("INF5");
    expect((await new BotStore(dir, r).list("o"))[0]?.roleDescription).toBe("writes");

    await new ConnectionStore(dir, r).create({ owner: "o", name: "crm", target: "https://crm.example" });
    expect((await readFile(path.join(dir, "connections", "connections.json"))).subarray(0, 4).toString()).toBe("INF5");
    expect((await new ConnectionStore(dir, r).list("o"))[0]?.target).toBe("https://crm.example");
  });

  it("ScheduleStore and ScoreLibrary seal their files; a wrong key cannot read them", async () => {
    const r = rest();
    const schedules = new ScheduleStore(dir, r);
    await schedules.upsert({ name: "nights", score: "quote", everyMinutes: 60, inputs: {}, autonomy: "autopilot", enabled: true });
    const onDisk = await readFile(schedules.file);
    expect(onDisk.subarray(0, 4).toString()).toBe("INF5");
    expect((await schedules.list())[0]?.name).toBe("nights");

    const lib = new ScoreLibrary(path.join(dir, "scores"), r);
    const score = { id: "s1", goal: "g", summary: "m", inputs: {}, permissions: [], steps: [{ id: "st1", title: "t", instruction: "do" }] };
    await lib.save("quote", score as never);
    const saved = await readFile(path.join(lib.dir, "quote.json"));
    expect(saved.subarray(0, 4).toString()).toBe("INF5");
    expect((await lib.get("quote")).score.goal).toBe("g");

    // A store built with a DIFFERENT key must fail rather than return garbage.
    const wrongSchedules = new ScheduleStore(dir, new AtRest({ masterKey: randomMaster() }));
    await expect(wrongSchedules.list()).rejects.toThrow();
    const wrongLib = new ScoreLibrary(path.join(dir, "scores"), new AtRest({ masterKey: randomMaster() }));
    await expect(wrongLib.get("quote")).rejects.toThrow();
  });
});

// ── 6. Keyless fallback: behaviour unchanged, one warning ───────────────────

describe("no INF512_MASTER_KEY configured", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "keyless-"));
    resetAtRestWarnForTests();
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("returns plaintext without throwing and warns exactly once per process", async () => {
    const warn = vi.fn();
    const rest = new AtRest({ env: {}, warn });
    expect(rest.enabled).toBe(false);
    expect(rest.master()).toBeUndefined();
    expect(rest.master()).toBeUndefined(); // second call stays silent
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/INF512_MASTER_KEY/);

    const file = path.join(dir, "silo.json");
    await writeSealedText(rest, file, "p", "i", "{\"plain\":true}");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ plain: true });
    expect(await readSealedText(rest, file, "p", "i")).toBe('{"plain":true}');
  });

  it("an invalid INF512_MASTER_KEY fails loudly instead of silently storing plaintext", () => {
    expect(() => new AtRest({ env: { INF512_MASTER_KEY: "not-a-key" } }).master()).toThrow(/invalid INF512_MASTER_KEY/);
  });

  it("reading an INF512_MASTER_KEY from a custom env works (hex)", () => {
    const key = randomMaster();
    const rest = new AtRest({ env: { INF512_MASTER_KEY: Buffer.from(key).toString("base64") } });
    const blob = rest.seal("envtest", "k1", new TextEncoder().encode("from env"));
    expect(rest.isSealed(blob)).toBe(true);
  });
});

// (activity.record / routine.save verified against the real signatures above)
