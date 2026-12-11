/**
 * inf512-v1 — 512-bit key material: AES-256-XTS (512-bit key) + SHA-512 / HKDF-SHA-512.
 * There is no "AES-512". Vetted primitives only (node:crypto).
 *
 * Envelope: "INF5" | ver(1) | alg(1) | salt(32) | iv/tweak(12 or 16) | ciphertext | tag(16 GCM | 64 HMAC XTS)
 */
import {
  createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual,
} from "node:crypto";

export const FORMAT = "inf512-v1";
export const MAGIC = Buffer.from("INF5");
export const VERSION = 1;
export const ALG_GCM = 1;
export const ALG_XTS = 2;
export const PRODUCT = "architect";
const SALT = 32;

export interface Ctx { purpose: string; id?: string; product?: string }

export function isEnvelope(b: Uint8Array): boolean {
  return b.length >= 6 && Buffer.from(b.subarray(0, 4)).equals(MAGIC);
}

export function checkMaster(master: Uint8Array): Buffer {
  if (master.length !== 64) throw new Error("inf512: master key must be 64 bytes (512 bits)");
  return Buffer.from(master);
}

/** HKDF-SHA-512 subkey; info = "inf512-v1|<product>|<purpose>|<id>". */
export function subkey(master: Uint8Array, salt: Uint8Array, ctx: Ctx, len: number): Buffer {
  const info = `${FORMAT}|${ctx.product ?? PRODUCT}|${ctx.purpose}|${ctx.id ?? ""}`;
  return Buffer.from(hkdfSync("sha512", checkMaster(master), salt, info, len));
}

const aad = (alg: number, ctx: Ctx) =>
  Buffer.from(`${FORMAT}|${ctx.product ?? PRODUCT}|${ctx.purpose}|${ctx.id ?? ""}|${alg}`);

/** Records / messages / payloads: AES-256-GCM, fresh 96-bit nonce, AAD binds product/purpose/version. */
export function seal(master: Uint8Array, plain: Uint8Array, ctx: Ctx): Buffer {
  const salt = randomBytes(SALT);
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", subkey(master, salt, ctx, 32), nonce);
  c.setAAD(aad(ALG_GCM, ctx));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, Buffer.from([VERSION, ALG_GCM]), salt, nonce, ct, c.getAuthTag()]);
}

export function open(master: Uint8Array, env: Uint8Array, ctx: Ctx): Buffer {
  const b = Buffer.from(env);
  if (!isEnvelope(b) || b[4] !== VERSION) throw new Error("inf512: not an inf512-v1 envelope");
  if (b[5] !== ALG_GCM) throw new Error("inf512: unexpected algorithm");
  const h = 6 + SALT + 12;
  if (b.length < h + 16) throw new Error("inf512: truncated");
  const d = createDecipheriv("aes-256-gcm", subkey(master, b.subarray(6, 6 + SALT), ctx, 32), b.subarray(6 + SALT, h));
  d.setAAD(aad(ALG_GCM, ctx));
  d.setAuthTag(b.subarray(b.length - 16));
  try { return Buffer.concat([d.update(b.subarray(h, b.length - 16)), d.final()]); }
  catch { throw new Error("inf512: authentication failed"); }
}
