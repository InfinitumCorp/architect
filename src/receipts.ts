/**
 * Proof Receipts™ — a local, tamper-evident chain of verified outcomes.
 *
 * "Prove it worked" is Architect's promise; the receipt is the part a person can keep.
 * Every run that passes verification appends one link: who ran, what was proven, which
 * model spent what, and the SHA-256 of plan, verdict and evidence — sealed into a hash
 * chain so any later edit of history breaks loudly. When Firmament Network is connected
 * the same digest is attested on-chain (see Architect.attest); the receipt is the copy
 * that exists even when no chain is reachable, with no network and no key required.
 *
 *   architect receipts                 # show the chain
 *   architect receipts --verify        # re-walk every hash; report the first break
 *   architect receipt <runId>          # print one run's receipt as markdown
 *   GET  /v1/receipts                  # the chain as JSON
 *   GET  /v1/receipts/verify           # { ok, length } or { ok: false, brokenAt }
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { AtRest } from "./crypto/atrest.js";
import { readSealedText, writeSealedText } from "./crypto/atrest.js";
import { withFileLock } from "./fs-safe.js";
import type { Run } from "./types.js";

export const GENESIS = "0".repeat(64);

/** One verified outcome, chained to the one before it. */
export interface ReceiptLink {
  /** Chain position, starting at 1. */
  n: number;
  runId: string;
  goal: string;
  verdictPassed: boolean;
  summary: string;
  /** SHA-256 over the run's score, verdict and evidence (same digest Firmament attestes). */
  digest: string;
  model?: string;
  usage?: { calls: number; inputTokens: number; outputTokens: number; costUsd: number };
  autonomy?: string;
  at: string;
  /** Hash of the previous link (genesis for n=1). */
  prev: string;
  /** Hash of this link: sha256(JSON.stringify(link minus hash)). */
  hash: string;
}

function linkHash(link: Omit<ReceiptLink, "hash">): string {
  return createHash("sha256").update(JSON.stringify(link)).digest("hex");
}

/** Append-only store for Proof Receipts. One file, sealed at rest like every other silo. */
export class ReceiptLedger {
  private file: string;
  constructor(
    dataDir: string,
    private rest?: AtRest,
    private now: () => string = () => new Date().toISOString(),
  ) {
    this.file = `${dataDir.replace(/[\\/]+$/, "")}/receipts.json`;
  }

  async all(): Promise<ReceiptLink[]> {
    try {
      const raw = await readSealedText(this.rest, this.file, "receipts", "ledger");
      if (raw === null) return []; // always a fresh array: callers (append) mutate what they get
      const parsed = JSON.parse(raw) as unknown;
      // Anything but a list is a replaced ledger, not an empty one: appending would start a new chain over it.
      if (!Array.isArray(parsed)) throw new Error("not a list");
      return parsed as ReceiptLink[];
    } catch {
      // A missing file is an empty ledger; a corrupt or tampered one must shout, not vanish.
      throw new Error("Proof Receipt ledger could not be read; it may have been altered");
    }
  }

  /** Seal the current run as the next link. Returns the link even when verification failed (marked). */
  append(run: Run): Promise<ReceiptLink> {
    // Read, extend and write as one unit: two runs finishing together must not both claim link n.
    return withFileLock(`ledger:${this.file}`, () => this.appendNow(run));
  }

  private async appendNow(run: Run): Promise<ReceiptLink> {
    const chain = await this.all();
    const last = chain[chain.length - 1];
    // Chaining onto a damaged last link would seal a new receipt over a broken chain.
    if (chain.length && !isLink(last)) throw new Error("Proof Receipt ledger could not be read; it may have been altered");
    const prev = last ? last.hash : GENESIS;
    const n = chain.length + 1;
    const base = {
      n,
      runId: run.id,
      goal: run.score.goal.slice(0, 2_000),
      verdictPassed: Boolean(run.verdict?.passed),
      summary: String(run.verdict?.summary ?? "").slice(0, 500),
      digest: createHash("sha256").update(JSON.stringify({ score: run.score, verdict: run.verdict, evidence: run.evidence })).digest("hex"),
      model: run.model,
      usage: run.usage
        ? { calls: run.usage.calls, inputTokens: run.usage.inputTokens, outputTokens: run.usage.outputTokens, costUsd: Math.round((run.usage.costUsd ?? 0) * 1e6) / 1e6 }
        : undefined,
      autonomy: run.autonomy,
      at: this.now(),
      prev,
    };
    const link: ReceiptLink = { ...base, hash: linkHash(base) };
    chain.push(link);
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeSealedText(this.rest, this.file, "receipts", "ledger", JSON.stringify(chain, null, 2));
    return link;
  }

  async forRun(runId: string): Promise<ReceiptLink | undefined> {
    return (await this.all()).find((l) => l.runId === runId);
  }

  /**
   * Re-walk the whole chain: each link's stored hash must match its recomputed hash and
   * reference the previous link exactly. Returns the first break, if any.
   */
  async verify(): Promise<{ ok: boolean; length: number; brokenAt?: number; reason?: string }> {
    const chain = await this.all();
    let prev = GENESIS;
    for (let i = 0; i < chain.length; i++) {
      const link = chain[i];
      if (!isLink(link)) return { ok: false, length: chain.length, brokenAt: i + 1, reason: `link ${i + 1} is not a receipt; the ledger was altered` };
      const { hash, ...rest } = link;
      if (link.n !== i + 1) return { ok: false, length: chain.length, brokenAt: link.n, reason: `chain position ${link.n} is out of order (expected ${i + 1})` };
      if (link.prev !== prev) return { ok: false, length: chain.length, brokenAt: link.n, reason: `link ${link.n} does not point at its predecessor` };
      if (linkHash(rest) !== hash) return { ok: false, length: chain.length, brokenAt: link.n, reason: `link ${link.n} does not match its own hash; it was edited after sealing` };
      prev = link.hash;
    }
    return { ok: true, length: chain.length };
  }
}

/** An entry shaped like a sealed link (a hand-edited ledger may hold anything). */
function isLink(x: unknown): x is ReceiptLink {
  return !!x && typeof x === "object" && !Array.isArray(x) && typeof (x as ReceiptLink).hash === "string";
}

/** One line of text: a goal or summary with line breaks could otherwise add its own "Outcome" line. */
const oneLine = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

/** A receipt a person can read, keep or forward: plain markdown, no tooling needed. */
export function receiptMarkdown(link: ReceiptLink): string {
  const u = link.usage;
  const lines = [
    `# Proof Receipt №${link.n}`,
    "",
    `- **Run:** \`${link.runId}\``,
    `- **Goal:** ${oneLine(link.goal)}`,
    `- **Outcome:** ${link.verdictPassed ? "VERIFIED" : "NOT VERIFIED"} — ${oneLine(link.summary) || "(no summary)"}`,
    `- **Autonomy:** ${link.autonomy ?? "accompaniment"}`,
    ...(u ? [`- **Model spend:** ${u.calls} calls · ${u.inputTokens.toLocaleString()} in / ${u.outputTokens.toLocaleString()} out · $${u.costUsd.toFixed(4)}${link.model ? ` (${link.model})` : ""}`] : []),
    `- **Evidence digest:** \`${link.digest}\``,
    `- **Sealed:** ${link.at}`,
    `- **Link:** \`${link.hash.slice(0, 32)}…\` ← previous \`${link.prev === GENESIS ? "genesis" : link.prev.slice(0, 32) + "…"}\``,
    "",
    "The digest covers the full plan, verdict and recorded evidence of the run. Re-verify",
    "the whole chain any time with `architect receipts --verify`; on Firmament Network the",
    "same digest carries a timestamped attestation when connected.",
    "",
  ];
  return lines.join("\n");
}
