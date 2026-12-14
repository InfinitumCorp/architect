import { randomUUID } from "node:crypto";
import { evaluateCommand, riskOf } from "./sandbox/execpolicy.js";
import { PERMISSIONS, type Autonomy, type Permission, type Risk } from "./types.js";

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
export const now = () => new Date().toISOString();

export function truncate(text: string, max = 12_000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]`;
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
  // An autonomy that is not one of the two acting levels (a typo from a caller) changes nothing either.
  if (autonomy !== "accompaniment" && autonomy !== "autopilot") {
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
  /\b(submit|pay|payment|purchase|buy|order|place order|checkout|check out|delete|remove|erase|send|publish|post|confirm|transfer|sign|agree|accept|book|reserve|subscribe|unsubscribe|deploy|merge|approve|cancel (?:subscription|order|account))\b/i;

export function classifyByLabel(label: string): Risk {
  return IRREVERSIBLE_WORDS.test(label) ? "irreversible" : "write";
}

/** SQL that destroys data, wherever it appears in a command line (psql -c, sqlite3, …). */
const DESTRUCTIVE_SQL = /\b(drop\s+(?:table|database|schema)|truncate\s+table)\b/i;

/** Risk of a shell command under the default command policy (see sandbox/execpolicy.ts). */
export function classifyCommand(command: string): Risk {
  if (DESTRUCTIVE_SQL.test(command)) return "irreversible";
  return riskOf(evaluateCommand(command).decision);
}

/** Bad input from a caller (API body, CLI flag, imported package). Maps to HTTP 400. */
export class InputError extends Error {}
/** A named thing that does not exist. Maps to HTTP 404. */
export class NotFoundError extends Error {}

/**
 * The permission limit a person put on a run. Undefined or null means none was given. Anything else
 * must be a list of known names: dropping a typo, or a bare string, would run with other limits
 * than the ones asked for.
 */
export function permissionLimit(v: unknown): Permission[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new InputError("permissions must be a list");
  const bad = v.filter((p) => !(PERMISSIONS as readonly unknown[]).includes(p));
  if (bad.length) throw new InputError(`unknown permissions: ${bad.join(", ")} (use ${PERMISSIONS.join(", ")})`);
  return v as Permission[];
}

/**
 * The page size for GET /runs. "abc" parses to NaN which JSON-encodes as null, and the SQL
 * store's `least(greatest(null,1),500)` is NULL -> no limit at all, so a typosquatted ?limit=
 * would return every run. Clamp to a sane integer instead.
 */
export function listLimit(v: string | null | undefined): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500) : 50;
}
