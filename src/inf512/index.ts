/** inf512-v1 key handling and storage helpers. Never logs or writes key material. */
import { readFileSync } from "node:fs";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Ctx, isEnvelope, open, seal } from "./core.js";
import { openFile, sealFile } from "./xts.js";

export * from "./core.js";
export { sealFile, openFile, SECTOR, assertXtsKey, xtsCrypt, tweak } from "./xts.js";

let override: Buffer | null | undefined;
/** Tests / embedders can inject a key (or null to force plaintext). */
export function setMasterKey(k: Uint8Array | null | undefined): void {
  override = k === undefined ? undefined : k === null ? null : Buffer.from(k);
}

function decode(s: string): Buffer {
  const t = s.trim();
  const b = /^[0-9a-f]{128}$/i.test(t) ? Buffer.from(t, "hex") : Buffer.from(t, "base64");
  if (b.length !== 64) throw new Error("inf512: master key must decode to 64 bytes (INF512_MASTER_KEY / INF512_KEY_FILE)");
  return b;
}

/** Master key from INF512_MASTER_KEY (base64/hex) or INF512_KEY_FILE; null = not configured. */
export function masterKey(): Buffer | null {
  if (override !== undefined) return override;
  const env = process.env.INF512_MASTER_KEY;
  if (env) return decode(env);
  const f = process.env.INF512_KEY_FILE;
  if (f) return decode(readFileSync(f, "utf8"));
  return null;
}

export const enabled = (): boolean => masterKey() !== null;

/** Seal text for storage; plaintext passthrough only when no master key is configured. */
export function sealText(text: string, ctx: Ctx): Buffer | string {
  const k = masterKey();
  return k ? seal(k, Buffer.from(text, "utf8"), ctx) : text;
}

/** Read stored bytes: envelopes are authenticated+decrypted; legacy plaintext is returned as-is (migration on next write). */
export function openText(raw: Uint8Array, ctx: Ctx): string {
  if (isEnvelope(raw)) {
    const k = masterKey();
    if (!k) throw new Error("inf512: data is encrypted but no master key is configured");
    return open(k, raw, ctx).toString("utf8");
  }
  return Buffer.from(raw).toString("utf8");
}

export async function readSecureText(file: string, ctx: Ctx): Promise<string> {
  return openText(await readFile(file), ctx);
}

/** Atomic write of sealed (or plaintext when unconfigured) text. */
export async function writeSecureText(file: string, text: string, ctx: Ctx): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, sealText(text, ctx));
  await rename(tmp, file);
}

/** Binary blobs (evidence, backups, caches): AES-256-XTS + HMAC-SHA-512. */
export function sealBlob(data: Uint8Array, ctx: Ctx): Uint8Array {
  const k = masterKey();
  return k ? sealFile(k, data, ctx) : data;
}
export function openBlob(raw: Uint8Array, ctx: Ctx): Uint8Array {
  if (!isEnvelope(raw)) return raw;
  const k = masterKey();
  if (!k) throw new Error("inf512: data is encrypted but no master key is configured");
  return openFile(k, raw, ctx);
}
