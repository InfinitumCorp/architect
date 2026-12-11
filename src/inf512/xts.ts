/**
 * File/volume-like storage: AES-256-XTS (512-bit key = two 256-bit halves) per 4096-byte sector,
 * 16-byte tweak from the sector index. XTS has NO authentication, so every file also carries
 * HMAC-SHA-512 over header+ciphertext, verified (constant time) before any decryption.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ALG_XTS, Ctx, MAGIC, VERSION, checkMaster, subkey, isEnvelope } from "./core.js";

export const SECTOR = 4096;
const SALT = 32;
const HEAD = 6 + SALT + 8; // magic+ver+alg, salt, plaintext length

export function assertXtsKey(key: Uint8Array): void {
  if (key.length !== 64) throw new Error("inf512: XTS key must be 64 bytes");
  if (Buffer.from(key.subarray(0, 32)).equals(Buffer.from(key.subarray(32)))) {
    throw new Error("inf512: XTS key halves must differ");
  }
}

export const tweak = (sector: number): Buffer => {
  const t = Buffer.alloc(16);
  t.writeBigUInt64LE(BigInt(sector), 0);
  return t;
};

/** Raw XTS over one buffer (>=16 bytes) with an explicit 16-byte tweak. Exported for known-answer tests. */
export function xtsCrypt(key: Uint8Array, tw: Uint8Array, data: Uint8Array, encrypt: boolean): Buffer {
  assertXtsKey(key);
  const mk = encrypt ? createCipheriv : createDecipheriv;
  const c = mk("aes-256-xts", key, tw);
  return Buffer.concat([c.update(data), c.final()]);
}

const keys = (master: Uint8Array, salt: Uint8Array, ctx: Ctx) => ({
  xts: subkey(master, salt, { ...ctx, purpose: `${ctx.purpose}|xts` }, 64),
  mac: subkey(master, salt, { ...ctx, purpose: `${ctx.purpose}|mac` }, 64),
});

export function sealFile(master: Uint8Array, plain: Uint8Array, ctx: Ctx): Buffer {
  checkMaster(master);
  const salt = randomBytes(SALT);
  const k = keys(master, salt, ctx);
  const head = Buffer.alloc(HEAD);
  MAGIC.copy(head); head[4] = VERSION; head[5] = ALG_XTS; salt.copy(head, 6);
  head.writeBigUInt64LE(BigInt(plain.length), 6 + SALT);
  const parts: Buffer[] = [];
  for (let off = 0, s = 0; off < plain.length; off += SECTOR, s++) {
    let blk = Buffer.from(plain.subarray(off, off + SECTOR));
    if (blk.length < 16) blk = Buffer.concat([blk, Buffer.alloc(16 - blk.length)]);
    parts.push(xtsCrypt(k.xts, tweak(s), blk, true));
  }
  const body = Buffer.concat([head, ...parts]);
  return Buffer.concat([body, createHmac("sha512", k.mac).update(body).digest()]);
}

export function openFile(master: Uint8Array, env: Uint8Array, ctx: Ctx): Buffer {
  checkMaster(master);
  const b = Buffer.from(env);
  if (!isEnvelope(b) || b[4] !== VERSION || b[5] !== ALG_XTS || b.length < HEAD + 64) {
    throw new Error("inf512: not an inf512-v1 file");
  }
  const k = keys(master, b.subarray(6, 6 + SALT), ctx);
  const body = b.subarray(0, b.length - 64);
  const mac = createHmac("sha512", k.mac).update(body).digest();
  if (!timingSafeEqual(mac, b.subarray(b.length - 64))) throw new Error("inf512: authentication failed");
  const len = Number(b.readBigUInt64LE(6 + SALT));
  const out: Buffer[] = [];
  for (let off = HEAD, s = 0; off < body.length; off += SECTOR, s++) {
    out.push(xtsCrypt(k.xts, tweak(s), body.subarray(off, off + SECTOR), false));
  }
  const plain = Buffer.concat(out);
  if (plain.length < len) throw new Error("inf512: truncated");
  return plain.subarray(0, len);
}
