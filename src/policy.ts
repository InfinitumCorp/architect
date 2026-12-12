import { randomUUID } from "node:crypto";
import { evaluateCommand, riskOf } from "./sandbox/execpolicy.js";
import type { Autonomy, Permission, Risk } from "./types.js";

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
export const now = () => new Date().toISOString();

export function truncate(text: string, max = 12_000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]`;
}

/**
 * Untrusted text for inside a data block such as <tool_output trust="untrusted">…</tool_output>:
 * a tag of the given name in the text cannot open or close the block (`</tool_output>` in a web
 * page would end the data and make what follows read as instructions).
 */
export function inertTags(text: string, tag: string): string {
  return text.replace(new RegExp(`<(\\s*/?\\s*)(${tag})`, "gi"), "&lt;$1$2");
}

/** What the gate decides for a single action. */
export type GateDecision =
  | { kind: "execute" }
  | { kind: "simulate"; reason: string }
  | { kind: "approve"; reason: string }
  | { kind: "block"; reason: string };

/**
 * The autonomy gate. Pure and deterministic so it can be audited and tested.
 *
 *  Rehearsal      – reads run; anything that changes the world is drafted, not executed.
 *  Accompaniment  – reads and routine writes run; irreversible actions pause for a person.
 *  Autopilot      – everything inside the granted permissions runs; irreversible actions still
 *                   pause unless the Score was granted `standing.irreversible`.
 *
 * A tool whose permission was not granted is always blocked, at every autonomy level.
 */
export function gate(opts: {
  autonomy: Autonomy;
  risk: Risk;
  required: Permission;
  granted: readonly Permission[];
}): GateDecision {
  const { autonomy, risk, required, granted } = opts;
  if (!granted.includes(required)) {
    return { kind: "block", reason: `permission "${required}" was not granted to this Score` };
  }
  if (risk === "read") return { kind: "execute" };
  if (autonomy === "rehearsal") {
    return { kind: "simulate", reason: "Rehearsal prepares drafts and never changes anything" };
  }
  if (risk === "write") return { kind: "execute" };
  // irreversible
  if (autonomy === "autopilot" && granted.includes("standing.irreversible")) return { kind: "execute" };
  return { kind: "approve", reason: "irreversible action needs a person's approval" };
}

/**
 * Attach an optional note to a gate decision.
 * With no note, or an execute decision, the same decision is returned.
 */
export function annotateDecision(decision: GateDecision, note?: string): GateDecision {
  if (!note || decision.kind === "execute") return decision;
  return { ...decision, reason: `${decision.reason} · ${note}` };
}

/** Words that make a click or keypress consequential (submits, payments, deletions, messages). */
const IRREVERSIBLE_WORDS =
  /\b(submit|pay|payment|purchase|buy|order|place order|checkout|check out|delete|remove|erase|send|publish|post|confirm|transfer|sign|agree|accept|book|reserve|subscribe|unsubscribe|deploy|merge|approve|cancel (?:subscription|order|account)|withdraw|donate|sell|bid|revoke|deactivate|terminate|discard|wipe)\b/i;

export function classifyByLabel(label: string): Risk {
  return IRREVERSIBLE_WORDS.test(label) ? "irreversible" : "write";
}

/**
 * Commands that destroy data, wherever they appear in a command line (psql -c, sqlite3, mysql -e,
 * mongosh --eval, redis-cli): DROP of any stored object, TRUNCATE (the TABLE keyword is optional),
 * database-dropping tools and cache flushes.
 */
const IDENT = '[\\w."`\\[\\]]+';
/** A statement ends after the name: a semicolon, a closing quote, the end, or a TRUNCATE option. */
const STATEMENT_END = "\\s*(?:[;'\",]|$|\\b(?:cascade|restrict|restart|continue)\\b)";
const DESTRUCTIVE_DATA = new RegExp(
  [
    String.raw`\bdrop\s+(?:table|database|schema|view|materialized\s+view|index|sequence|user|role|owned|collection|keyspace)\b`,
    String.raw`\btruncate\s+table\b`,
    // The TABLE keyword is optional; "truncate long lines" in a message is not a statement.
    `\\btruncate\\s+(?:only\\s+)?${IDENT}${STATEMENT_END}`,
    // DELETE FROM a table with nothing after it (no WHERE) empties the table.
    `\\bdelete\\s+from\\s+(?:only\\s+)?${IDENT}${STATEMENT_END}`,
    String.raw`\bdropdb\b`,
    String.raw`\bflush(?:all|db)\b`,
    String.raw`\bdropDatabase\s*\(|\.drop\s*\(\s*\)`,
  ].join("|"),
  "im",
);

/** Risk of a shell command under the default command policy (see sandbox/execpolicy.ts). */
export function classifyCommand(command: string): Risk {
  if (DESTRUCTIVE_DATA.test(command)) return "irreversible";
  return riskOf(evaluateCommand(command).decision);
}

/** Bad input from a caller (API body, CLI flag, imported package). Maps to HTTP 400. */
export class InputError extends Error {}
/** A named thing that does not exist. Maps to HTTP 404. */
export class NotFoundError extends Error {}

/**
 * The page size for GET /runs. "abc" parses to NaN which JSON-encodes as null, and the SQL
 * store's `least(greatest(null,1),500)` is NULL -> no limit at all, so a typosquatted ?limit=
 * would return every run. Clamp to a sane integer instead.
 */
export function listLimit(v: string | null | undefined): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500) : 50;
}

/**
 * A fetch Request's body as UTF-8 text, or null once it passes `limit` bytes (a declared
 * Content-Length over the limit is refused before reading). Never truncates.
 */
export async function readTextLimited(req: Request, limit: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > limit) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
