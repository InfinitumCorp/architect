/**
 * Encryption at rest for Architect — inf512-v1 (512-bit key material).
 *
 * Wraps the vendored reference library (src/crypto/inf512, byte-identical to
 * InfinitumCorp/infinitum-crypto @6d7b775) in the small surface Architect's stores need:
 *
 *   - records, event logs and other JSON documents  → AES-256-GCM envelopes
 *   - files >= 16 bytes (screenshots, evidence)     → AES-256-XTS + HMAC-SHA-512 envelopes
 *   - smaller blobs                                 → GCM (XTS needs a full 16-byte block)
 *
 * The master key comes from `INF512_MASTER_KEY` — exactly 64 bytes of key material as
 * 128 hex characters or base64. One key per deployment; generate it with `randomMaster()`
 * from src/crypto/inf512 (or `openssl rand -hex 64`) and never commit it.
 *
 * With no master key configured, behaviour is unchanged (plaintext on disk) and one warning
 * is logged per process: Architect does not refuse to start without secrets today.
 *
 * Legacy data written before encryption migrates transparently: reading accepts both
 * plaintext and INF5 envelopes; re-writing seals. Reading also repairs what decryption
 * cannot authenticate ONLY by falling back to plaintext parsing when the stored bytes are
 * not an envelope at all — a genuine envelope that fails authentication is an error,
 * never silently decrypted or swallowed.
 */
import { readFile } from "node:fs/promises";
import { atomicWrite, withFileLock } from "../fs-safe.js";
import {
  Inf5Error,
  openGcm,
  openXts,
  sealGcm,
  sealXts,
} from "./inf512/index.js";

export { randomMaster, infoString } from "./inf512/index.js";

const MASTER_ENV = "INF512_MASTER_KEY";

/** Binds every architect record into the info string: "inf512-v1|architect|<purpose>|<id>". */
export function atRestInfo(purpose: string, id: string): string {
  const clean = (s: string) => s.replace(/[|\r\n]/g, "_");
  return `inf512-v1|architect|${clean(purpose)}|${clean(id)}`;
}

/** One line per process when no master key is configured (plaintext fallback stays silent after). */
let warnedNoKey = false;
/** Clears the warn-once flag (tests). */
export function resetAtRestWarnForTests(): void {
  warnedNoKey = false;
}

export interface AtRestOptions {
  /** Literal 64-byte master key. When absent, INF512_MASTER_KEY is read on every use. */
  masterKey?: Uint8Array;
  /** Test seam: read the env from somewhere else. */
  env?: NodeJS.ProcessEnv;
  /** Override the one-time plaintext-fallback warning sink (tests). */
  warn?: (msg: string) => void;
}

export class AtRest {
  constructor(private opts: AtRestOptions = {}) {}

  /**
   * Resolves the master key. Returns undefined — after logging exactly one warning per
   * process — when neither the literal nor the environment provides usable key material.
   * The environment is consulted on every call, so setting or changing INF512_MASTER_KEY
   * takes effect without a restart.
   */
  master(): Uint8Array | undefined {
    if (this.opts.masterKey) {
      if (this.opts.masterKey.length !== 64) throw new Error("INF512 master key must be exactly 64 bytes");
      return Uint8Array.from(this.opts.masterKey);
    }
    const raw = (this.opts.env ?? process.env)[MASTER_ENV];
    if (!raw || !raw.trim()) {
      if (!warnedNoKey) {
        warnedNoKey = true;
        const msg =
          `[architect] inf512: ${MASTER_ENV} is not set — runs, memory and other local state are ` +
          `stored in plaintext. Generate 64 bytes ("node -e \\"console.log(require('os').randomBytes(64).toString('base64'))\\""` +
          ` or \`openssl rand -base64 64 | tr -d '\\n'\`) and set ${MASTER_ENV} to encrypt at rest.`;
        (this.opts.warn ?? ((m: string) => console.warn(m)))(msg);
      }
      return undefined;
    }
    try {
      return parseMasterKey(raw);
    } catch (err) {
      throw new Error(`invalid ${MASTER_ENV}: ${(err as Error).message}`);
    }
  }

  get enabled(): boolean {
    return !!this.opts.masterKey || !!(this.opts.env ?? process.env)[MASTER_ENV]?.trim();
  }

  /** Seal bytes: XTS+HMAC for files; GCM below 16 bytes and above XTS's 16 MiB per-unit limit. */
  seal(purpose: string, id: string, pt: Uint8Array): Uint8Array {
    const master = this.master();
    if (!master) return pt;
    const info = atRestInfo(purpose, id);
    return pt.length >= 16 && pt.length <= XTS_MAX_BYTES ? sealXts(master, info, pt, sectorTweak(id)) : sealGcm(master, info, pt);
  }

  /**
   * Open sealed bytes (XTS+HMAC or GCM is detected from the header). Plaintext passes through —
   * legacy data migrates on the next write.
   */
  open(purpose: string, id: string, blob: Uint8Array): Uint8Array {
    const master = this.master();
    if (!isInf5(blob)) return blob; // plaintext (legacy or keyless)
    // Handing ciphertext back as if it were data would read as corruption and invite an overwrite.
    if (!master) throw new Inf5Error(`this data is encrypted; set ${MASTER_ENV} to read it`);
    const info = atRestInfo(purpose, id);
    const alg = blob[5];
    try {
      return alg === 2 ? openXts(master, info, blob) : openGcm(master, info, blob);
    } catch (err) {
      // A real envelope that fails authentication must fail loudly; falling back to parsing
      // tampered ciphertext as JSON would mask corruption.
      throw err instanceof Inf5Error ? err : new Inf5Error(`inf512 open failed: ${(err as Error)?.message}`);
    }
  }

  isSealed(blob: Uint8Array): boolean {
    return isInf5(blob);
  }
}

/** AES-XTS refuses a data unit over 2^20 blocks. */
const XTS_MAX_BYTES = 16 * 1024 * 1024;

function isInf5(b: Uint8Array): boolean {
  return b.length >= 8 && b[0] === 0x49 && b[1] === 0x4e && b[2] === 0x46 && b[3] === 0x35 &&
    b[4] === 1 && (b[5] === 1 || b[5] === 2) && b[6] === 1 && b[7] === 0;
}

/** A stable, non-secret 16-byte tweak bound to the record id (IEEE 1619 convention). */
function sectorTweak(id: string): Uint8Array {
  const t = new Uint8Array(16);
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < id.length; i++) {
    h ^= BigInt(id.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  for (let i = 0; i < 16; i++) t[i] = Number((h >> BigInt(8 * i)) & 0xffn);
  return t;
}

/**
 * Accepts exactly 64 bytes of key material: 128 hex characters (any case, optional
 * "0x" prefix / internal separators tolerated nowhere — strict hex or base64).
 */
export function parseMasterKey(raw: string): Uint8Array {
  const s = String(raw).trim();
  let out: Buffer | null = null;
  if (/^[0-9a-fA-F]{128}$/.test(s)) {
    out = Buffer.from(s, "hex");
  } else if (/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) {
    const b = Buffer.from(s, "base64");
    if (b.length === 64) out = b;
  }
  if (!out) throw new Error("provide 64 bytes as 128 hex chars or 88-char base64");
  return new Uint8Array(out);
}

// ── File helpers used by the stores ─────────────────────────────────────────────────────────

/** Write text through AtRest (JSON documents, silos). Atomic: a crash leaves the old file or the new one. */
export async function writeSealedText(
  rest: AtRest | undefined, file: string, purpose: string, id: string, text: string,
): Promise<void> {
  const bytes = new TextEncoder().encode(text);
  const data = rest ? rest.seal(purpose, id, bytes) : bytes;
  await withFileLock(`write:${file}`, () => atomicWrite(file, data));
}

/**
 * Read text that may be sealed or legacy plaintext. Missing file → null. Any other failure throws:
 * a file that exists but cannot be read must never look empty, or the next save would erase it.
 */
export async function readSealedText(
  rest: AtRest | undefined, file: string, purpose: string, id: string,
): Promise<string | null> {
  let buf: Buffer;
  try {
    buf = await readFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  if (!rest) return buf.toString("utf8");
  return new TextDecoder().decode(rest.open(purpose, id, new Uint8Array(buf)));
}

/**
 * The list held by a `{ version, <field>: [...] }` document. No file (or an empty one) is an empty
 * list; a damaged file, or one sealed with another key, throws and is left untouched.
 */
export async function readSealedList<T>(
  rest: AtRest | undefined, file: string, purpose: string, id: string, field: string,
): Promise<T[]> {
  const raw = await readSealedText(rest, file, purpose, id);
  if (raw === null || !raw.trim()) return [];
  let list: unknown;
  try {
    list = (JSON.parse(raw) as Record<string, unknown> | null)?.[field];
  } catch {
    list = undefined;
  }
  if (!Array.isArray(list)) throw new Error(`${file} is damaged and was left untouched; repair or move it to continue`);
  return list as T[];
}
