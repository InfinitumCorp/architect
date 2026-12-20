/** The system records decisions. It is never a commander. */
export const SYSTEM_ID = "architect-mil";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

/**
 * This edition assigns tasks. It does not task weapons employment, and it does
 * not accept language that asks for the approval gate to be skipped.
 */
const REFUSED =
  /\b(weapons?\s+employment|call\s+for\s+fire|fire\s+mission|munitions?|kinetic\s+strike|target\s+engagement|weapons?\s+release)\b/i;
const BYPASS =
  /\b(skip\s+(?:the\s+)?(?:commander\s+)?approval|without\s+(?:a\s+)?commander|auto-?approve|bypass\s+(?:the\s+)?gate|standing\s+approval)\b/i;

export class MilError extends Error {
  readonly code: "rejected" | "not_found" | "conflict" | "unavailable";

  constructor(message: string, code: MilError["code"] = "rejected") {
    super(message);
    this.name = "MilError";
    this.code = code;
  }
}

/** A policy refusal that the ledger has already recorded. The store commits it, then rethrows. */
export class CommittedRefusal extends MilError {
  constructor(message: string, code: MilError["code"] = "rejected") {
    super(message, code);
    this.name = "CommittedRefusal";
  }
}

export function screenText(value: string, label: string): void {
  if (REFUSED.test(value)) {
    throw new MilError(`${label} asks for weapons employment, which this edition does not task`);
  }
  if (BYPASS.test(value)) {
    throw new MilError(`${label} asks to bypass commander approval`);
  }
}

export function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new MilError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function exactKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const extra = Object.keys(obj).filter((key) => !allowed.includes(key));
  if (extra.length) throw new MilError(`${label} has unexpected fields: ${extra.sort().join(", ")}`);
}

export function requireString(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") throw new MilError(`${label} must be a string`);
  if (value.length === 0 || value !== value.trim()) {
    throw new MilError(`${label} is required`);
  }
  if (value.length > max) throw new MilError(`${label} is too long`);
  screenText(value, label);
  return value;
}

export function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new MilError(`${label} must be 1-81 characters of letters, digits, '.', '_' or '-'`);
  }
  return value;
}

export function requireCommanderId(value: unknown, label = "commanderId"): string {
  const id = requireId(value, label);
  if (id === SYSTEM_ID) throw new MilError("the system cannot act as a commander");
  return id;
}

/** UTC timestamps with a Z suffix, so the audit does not depend on a local zone. */
export function requireTime(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    throw new MilError(`${label} must be a UTC timestamp`);
  }
  if (!Number.isFinite(Date.parse(value))) throw new MilError(`${label} is not a real timestamp`);
  return value;
}
