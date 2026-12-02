import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Run } from "./types.js";
import type { RunStoreLike } from "./store.js";

/**
 * Verified receipts: a tamper-evident record of what a run promised (its intent) and what it proved.
 *
 * A receipt binds the Score (goal, permissions, steps, success criteria), every action taken, a SHA-256 of
 * every piece of evidence (including evidence files on disk), and the verdict into one hash chain with a
 * single root. `verified` is true only when the run succeeded and every success criterion was met.
 * When a key is given (ARCHITECT_RECEIPT_KEY), the root is also signed with HMAC-SHA256.
 *
 * Anyone holding the receipt and the run can re-check it with verifyReceipt(): change any action, evidence
 * file, criterion or the goal, and the receipt no longer matches.
 */

export const RECEIPT_VERSION = 1;

export interface ReceiptEntry {
  /** "intent", "action:<id>", "evidence:<id>", "verdict". */
  kind: string;
  /** SHA-256 of the canonical JSON of the entry's content. */
  digest: string;
  /** SHA-256 of (previous link + digest): the chain. */
  link: string;
}

export interface Receipt {
  version: number;
  runId: string;
  goal: string;
  status: Run["status"];
  /** True only when the run succeeded and every success criterion was confirmed met. */
  verified: boolean;
  criteria: { total: number; met: number };
  counts: { actions: number; evidence: number };
  entries: ReceiptEntry[];
  /** The last link of the chain. */
  root: string;
  /** HMAC-SHA256 of the root, when signed. */
  signature?: { alg: "HMAC-SHA256"; keyId?: string; value: string };
  issuedAt: string;
}

export interface ReceiptCheck {
  valid: boolean;
  problems: string[];
}

export interface ReceiptOptions {
  /** Signing key. Defaults to ARCHITECT_RECEIPT_KEY; unsigned when neither is set. */
  key?: string;
  keyId?: string;
  /** Reads evidence files so their bytes are part of the receipt. */
  store?: Pick<RunStoreLike, "getFile">;
  now?: () => Date;
}

/** JSON with object keys sorted, so the same content always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = sortKeys(val);
    }
    return out;
  }
  return v;
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const GENESIS = "0".repeat(64);

function keyFrom(opts: ReceiptOptions): string | undefined {
  const k = opts.key ?? process.env.ARCHITECT_RECEIPT_KEY;
  return k ? k : undefined;
}

/** The content each chain entry commits to, in order. */
async function contents(run: Run, store?: Pick<RunStoreLike, "getFile">): Promise<Array<{ kind: string; body: unknown }>> {
  const s = run.score;
  const items: Array<{ kind: string; body: unknown }> = [
    {
      kind: "intent",
      body: {
        runId: run.id,
        goal: s.goal,
        inputs: s.inputs,
        permissions: s.permissions,
        hosts: s.hosts,
        steps: s.steps.map((st) => ({ id: st.id, title: st.title, instruction: st.instruction, instruments: st.instruments, checkpoint: st.checkpoint })),
        successCriteria: s.successCriteria,
        autonomy: run.autonomy,
        owner: run.owner,
        createdAt: run.createdAt,
      },
    },
  ];
  for (const a of run.actions) {
    items.push({
      kind: `action:${a.id}`,
      body: {
        id: a.id, stepId: a.stepId, instrument: a.instrument, tool: a.tool, risk: a.risk, outcome: a.outcome,
        input: sha256(canonicalJson(a.input ?? null)), output: sha256(a.output ?? ""), approval: a.approval, at: a.at,
      },
    });
  }
  for (const e of run.evidence) {
    let file: string | undefined;
    if (e.path && store) {
      try {
        file = sha256(await store.getFile(run.id, e.path));
      } catch {
        file = "missing";
      }
    }
    items.push({
      kind: `evidence:${e.id}`,
      body: { id: e.id, stepId: e.stepId, kind: e.kind, label: e.label, path: e.path, content: e.content === undefined ? undefined : sha256(e.content), file, at: e.at },
    });
  }
  items.push({ kind: "verdict", body: { status: run.status, verdict: run.verdict ?? null, error: run.error } });
  return items;
}

function chain(items: Array<{ kind: string; body: unknown }>): ReceiptEntry[] {
  let prev = GENESIS;
  return items.map(({ kind, body }) => {
    const digest = sha256(canonicalJson({ kind, body }));
    prev = sha256(prev + digest);
    return { kind, digest, link: prev };
  });
}

function isVerified(run: Run): boolean {
  const v = run.verdict;
  return run.status === "succeeded" && !!v && v.passed && v.criteria.length > 0 && v.criteria.every((c) => c.met);
}

function sign(root: string, key: string) {
  return createHmac("sha256", key).update(root).digest("hex");
}

/** Issue a receipt for a run. */
export async function createReceipt(run: Run, opts: ReceiptOptions = {}): Promise<Receipt> {
  const entries = chain(await contents(run, opts.store));
  const root = entries[entries.length - 1]!.link;
  const key = keyFrom(opts);
  const criteria = run.verdict?.criteria ?? [];
  return {
    version: RECEIPT_VERSION,
    runId: run.id,
    goal: run.score.goal,
    status: run.status,
    verified: isVerified(run),
    criteria: { total: criteria.length, met: criteria.filter((c) => c.met).length },
    counts: { actions: run.actions.length, evidence: run.evidence.length },
    entries,
    root,
    ...(key ? { signature: { alg: "HMAC-SHA256" as const, ...(opts.keyId ? { keyId: opts.keyId } : {}), value: sign(root, key) } } : {}),
    issuedAt: (opts.now?.() ?? new Date()).toISOString(),
  };
}

/**
 * Check a receipt. Always checks the chain is internally consistent; with `run`, checks the receipt
 * matches that run entry by entry; with a key, checks the signature (a signed receipt with no key to
 * check it against is reported, not silently accepted).
 */
export async function verifyReceipt(receipt: Receipt, run?: Run, opts: ReceiptOptions = {}): Promise<ReceiptCheck> {
  const problems: string[] = [];
  if (receipt.version !== RECEIPT_VERSION) problems.push(`unsupported receipt version ${receipt.version}`);
  if (!Array.isArray(receipt.entries) || !receipt.entries.length) problems.push("receipt has no entries");
  else {
    let prev = GENESIS;
    for (const e of receipt.entries) {
      if (sha256(prev + e.digest) !== e.link) {
        problems.push(`chain broken at ${e.kind}`);
        break;
      }
      prev = e.link;
    }
    if (prev !== receipt.root) problems.push("root does not match the chain");
  }

  const key = keyFrom(opts);
  if (receipt.signature) {
    if (!key) problems.push("receipt is signed but no key was given to check it");
    else {
      const want = Buffer.from(sign(receipt.root, key), "hex");
      const got = Buffer.from(String(receipt.signature.value), "hex");
      if (want.length !== got.length || !timingSafeEqual(want, got)) problems.push("signature does not match");
    }
  } else if (key) problems.push("receipt is not signed");

  if (run) {
    const fresh = chain(await contents(run, opts.store));
    if (receipt.runId !== run.id) problems.push("receipt is for a different run");
    if (receipt.goal !== run.score.goal) problems.push("goal differs from the run");
    if (receipt.verified !== isVerified(run)) problems.push("verified flag differs from the run's verdict");
    if (fresh.length !== receipt.entries?.length) problems.push(`entry count differs (receipt ${receipt.entries?.length ?? 0}, run ${fresh.length})`);
    const n = Math.min(fresh.length, receipt.entries?.length ?? 0);
    for (let i = 0; i < n; i++) {
      const a = receipt.entries[i]!;
      const b = fresh[i]!;
      if (a.kind !== b.kind || a.digest !== b.digest) problems.push(`${b.kind} differs from the run`);
    }
  }
  return { valid: problems.length === 0, problems };
}
