import { canonical, sha256 } from "./canonical.js";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface AuditEvent {
  kind: string;
  at: string;
  payload: { [key: string]: Json };
}

export interface AuditRecord extends AuditEvent {
  index: number;
  prev: string;
  hash: string;
}

/** First link of every chain. Changing it invalidates ledgers already shipped. */
export const GENESIS = sha256("architect-mil/audit/v1");

export function appendAudit(audit: AuditRecord[], event: AuditEvent): AuditRecord {
  const index = audit.length;
  const prev = index === 0 ? GENESIS : audit[index - 1]!.hash;
  const body = canonical({ index, at: event.at, kind: event.kind, payload: event.payload });
  const record: AuditRecord = { ...event, index, prev, hash: sha256(`${prev}\n${body}`) };
  audit.push(record);
  return record;
}

export function isPayload(value: unknown): value is { [key: string]: Json } {
  return isJson(value) && value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isJson(value: unknown): value is Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).every(isJson);
  return false;
}

export function verifyChain(
  audit: readonly AuditRecord[],
): { ok: true; length: number } | { ok: false; length: number; index: number; reason: string } {
  let prev = GENESIS;
  for (let index = 0; index < audit.length; index++) {
    const record = audit[index]!;
    if (record.index !== index) return { ok: false, length: audit.length, index, reason: "index does not follow" };
    if (record.prev !== prev) return { ok: false, length: audit.length, index, reason: "previous hash does not match" };
    const body = canonical({ index: record.index, at: record.at, kind: record.kind, payload: record.payload });
    const hash = sha256(`${prev}\n${body}`);
    if (record.hash !== hash) return { ok: false, length: audit.length, index, reason: "hash does not match" };
    prev = record.hash;
  }
  return { ok: true, length: audit.length };
}
