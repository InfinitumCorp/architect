/**
 * Freefall client-brain wire protocol v1: JSON-Schema validation for envelopes,
 * and the 13-byte binary media header.
 * Schema data from walidboulanouar/freefall protocol/freefall-protocol.v1.json (MIT).
 * Validator is an original implementation of the JSON-Schema subset that file uses.
 */
import { PROTOCOL_V1 } from './protocolSchema.js';

export const PROTOCOL = PROTOCOL_V1 as Record<string, any>;
export const PROTOCOL_VERSION: number = PROTOCOL['x-version'];
export const MODES: readonly string[] = PROTOCOL['x-modes'];
export const DEFAULT_MODE: string = PROTOCOL['x-default-mode'];
export const CAPABILITIES: readonly string[] = PROTOCOL['x-capabilities'];
export const CLIENT_ERRORS: readonly string[] = PROTOCOL['x-client-errors'];
export const EVENT_TYPES: readonly string[] = PROTOCOL['$defs'].Envelope.properties.type.enum;

type Schema = Record<string, any>;

function typeOf(v: unknown): string[] {
  if (v === null) return ['null'];
  if (Array.isArray(v)) return ['array'];
  if (typeof v === 'number') return Number.isInteger(v) ? ['integer', 'number'] : ['number'];
  return [typeof v];
}

function resolve(ref: string): Schema {
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`);
  let cur: any = PROTOCOL;
  for (const part of ref.slice(2).split('/')) cur = cur?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  if (!cur) throw new Error(`unresolved $ref ${ref}`);
  return cur;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function check(schema: Schema, value: unknown, path: string, errors: string[]): void {
  if (schema.$ref) check(resolve(schema.$ref), value, path, errors);
  if (schema.allOf) for (const s of schema.allOf) check(s, value, path, errors);
  if (schema.if) {
    const probe: string[] = [];
    check(schema.if, value, path, probe);
    if (probe.length === 0 && schema.then) check(schema.then, value, path, errors);
    else if (probe.length > 0 && schema.else) check(schema.else, value, path, errors);
  }
  if (schema.oneOf) {
    const passing = schema.oneOf.filter((s: Schema) => {
      const e: string[] = [];
      check(s, value, path, e);
      return e.length === 0;
    }).length;
    if (passing !== 1) errors.push(`${path || '/'}: must match exactly one alternative (matched ${passing})`);
  }
  if ('const' in schema && !deepEqual(schema.const, value)) errors.push(`${path || '/'}: must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e: unknown) => deepEqual(e, value))) {
    errors.push(`${path || '/'}: must be one of ${JSON.stringify(schema.enum)}`);
  }
  if (schema.type) {
    const want: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    const have = typeOf(value);
    if (!want.some((t) => have.includes(t))) {
      errors.push(`${path || '/'}: expected ${want.join('|')}, got ${have[0]}`);
      return;
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path || '/'}: below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path || '/'}: above maximum ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      errors.push(`${path || '/'}: must be above ${schema.exclusiveMinimum}`);
    }
  }
  if (typeof value === 'string') {
    const len = [...value].length;
    if (schema.minLength !== undefined && len < schema.minLength) errors.push(`${path || '/'}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && len > schema.maxLength) errors.push(`${path || '/'}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${path || '/'}: does not match ${schema.pattern}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path || '/'}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path || '/'}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => check(schema.items, v, `${path}/${i}`, errors));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) {
      errors.push(`${path || '/'}: more than ${schema.maxProperties} properties`);
    }
    for (const r of schema.required ?? []) if (!Object.hasOwn(obj, r)) errors.push(`${path || '/'}: missing required '${r}'`);
    const props: Schema = schema.properties ?? {};
    for (const k of keys) {
      if (Object.hasOwn(props, k)) check(props[k], obj[k], `${path}/${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${path || '/'}: unknown field '${k}'`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        check(schema.additionalProperties, obj[k], `${path}/${k}`, errors);
      }
    }
  }
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/** Validate any value against a `$defs` entry (e.g. 'SessionCreate'). */
export function validateDef(name: string, value: unknown): ValidationResult {
  const def = Object.hasOwn(PROTOCOL["$defs"], name) ? PROTOCOL["$defs"][name] : undefined;
  if (!def) throw new Error(`unknown protocol definition ${name}`);
  const errors: string[] = [];
  check(def, value, '', errors);
  return { ok: errors.length === 0, errors };
}

/** Validate a client frame: `{type, data}` plus optional id/session/ts. */
export function validateEnvelope(frame: unknown): ValidationResult {
  const errors: string[] = [];
  check(PROTOCOL['$defs'].Envelope, frame, '', errors);
  return { ok: errors.length === 0, errors };
}

/** Validate a frame the brain sends: the envelope plus the mandatory id/session/ts. */
export function validateBrainEnvelope(frame: unknown): ValidationResult {
  const errors: string[] = [];
  check(PROTOCOL['$defs'].Envelope, frame, '', errors);
  check(PROTOCOL['$defs'].BrainEnvelope, frame, '', errors);
  return { ok: errors.length === 0, errors };
}

/** The `$defs` names that carry events a given direction sends. */
export function eventsFor(direction: 'client-to-brain' | 'brain-to-client'): string[] {
  const out = new Set<string>();
  for (const def of Object.values<any>(PROTOCOL['$defs'])) {
    if (def['x-direction'] === direction) for (const e of def['x-events'] ?? []) out.add(e);
  }
  return [...out];
}

let counter = 0;
/** Build a brain envelope (always fills id, session, ts). */
export function brainFrame(type: string, data: Record<string, unknown>, session: string | null, now = Date.now()) {
  counter = (counter + 1) % 0xffffff;
  return { type, id: `b${now.toString(36)}${counter.toString(36)}`, session, ts: now / 1000, data };
}

// ------------------------------------------------------------- media header
export const MEDIA_HEADER_BYTES: number = PROTOCOL['x-media'].header_bytes;
export const MEDIA_KINDS = { screenFrame: 1, audioIn: 2, voiceOut: 3 } as const;

export interface MediaHeader {
  kind: number;
  ts: number;
  seq: number;
}

/** Header is big endian `>BdI`: kind uint8, ts float64, seq uint32. */
export function encodeMedia(h: MediaHeader, payload: Uint8Array): Uint8Array {
  if (![1, 2, 3].includes(h.kind)) throw new Error(`unknown media kind ${h.kind}`);
  const out = new Uint8Array(MEDIA_HEADER_BYTES + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, h.kind);
  dv.setFloat64(1, h.ts, false);
  dv.setUint32(9, h.seq >>> 0, false);
  out.set(payload, MEDIA_HEADER_BYTES);
  return out;
}

export function decodeMedia(buf: Uint8Array): { header: MediaHeader; payload: Uint8Array } {
  if (buf.length < MEDIA_HEADER_BYTES) throw new Error(`media frame shorter than its ${MEDIA_HEADER_BYTES}-byte header`);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const kind = dv.getUint8(0);
  if (![1, 2, 3].includes(kind)) throw new Error(`unknown media kind ${kind}`);
  return {
    header: { kind, ts: dv.getFloat64(1, false), seq: dv.getUint32(9, false) },
    payload: buf.subarray(MEDIA_HEADER_BYTES),
  };
}
