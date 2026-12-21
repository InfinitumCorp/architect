/**
 * Small TOML reader for Freefall config files (replaces Python's tomllib,
 * which walidboulanouar/freefall config.py uses). Supports comments, tables
 * and dotted table names, dotted keys, basic/literal strings (single line),
 * integers, floats, booleans, arrays (multi-line) and inline tables.
 * Dates, multi-line strings and arrays of tables are rejected.
 */
export type TomlValue = string | number | boolean | TomlValue[] | { [k: string]: TomlValue };
export type TomlTable = { [k: string]: TomlValue };

export class TomlError extends Error {
  constructor(message: string, line: number) { super(`${message} (line ${line})`); this.name = 'TomlError'; }
}

class Reader {
  pos = 0;
  line = 1;
  constructor(readonly s: string) {}
  get eof(): boolean { return this.pos >= this.s.length; }
  peek(): string { return this.s[this.pos] ?? ''; }
  fail(msg: string): never { throw new TomlError(msg, this.line); }
  skipInline(): void { while (this.peek() === ' ' || this.peek() === '\t') this.pos++; }
  skipWsComments(): void {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\r') this.pos++;
      else if (c === '\n') { this.pos++; this.line++; }
      else if (c === '#') { while (!this.eof && this.peek() !== '\n') this.pos++; }
      else return;
    }
  }
}

const ESC: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };

function readBasicString(r: Reader): string {
  r.pos++; // opening quote
  let out = '';
  for (;;) {
    if (r.eof || r.peek() === '\n') r.fail('unterminated string');
    const c = r.s[r.pos++];
    if (c === '"') return out;
    if (c !== '\\') { out += c; continue; }
    const e = r.s[r.pos++];
    if (e in ESC) out += ESC[e];
    else if (e === 'u' || e === 'U') {
      const n = e === 'u' ? 4 : 8;
      const hex = r.s.slice(r.pos, r.pos + n);
      if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(hex)) r.fail('bad unicode escape');
      r.pos += n;
      out += String.fromCodePoint(parseInt(hex, 16));
    } else r.fail('bad escape');
  }
}

function readLiteralString(r: Reader): string {
  r.pos++;
  const end = r.s.indexOf("'", r.pos);
  const nl = r.s.indexOf('\n', r.pos);
  if (end < 0 || (nl >= 0 && nl < end)) r.fail('unterminated string');
  const out = r.s.slice(r.pos, end);
  r.pos = end + 1;
  return out;
}

function readKeyPart(r: Reader): string {
  r.skipInline();
  const c = r.peek();
  if (c === '"') return readBasicString(r);
  if (c === "'") return readLiteralString(r);
  const m = /^[A-Za-z0-9_-]+/.exec(r.s.slice(r.pos, r.pos + 256));
  if (!m) r.fail('expected a key');
  r.pos += m[0].length;
  return m[0];
}

function readKeyPath(r: Reader): string[] {
  const parts = [readKeyPart(r)];
  for (;;) {
    r.skipInline();
    if (r.peek() !== '.') return parts;
    r.pos++;
    parts.push(readKeyPart(r));
  }
}

function readValue(r: Reader): TomlValue {
  r.skipInline();
  const c = r.peek();
  if (c === '"') {
    if (r.s.startsWith('"""', r.pos)) r.fail('multi-line strings are not supported');
    return readBasicString(r);
  }
  if (c === "'") {
    if (r.s.startsWith("'''", r.pos)) r.fail('multi-line strings are not supported');
    return readLiteralString(r);
  }
  if (c === '[') {
    r.pos++;
    const arr: TomlValue[] = [];
    for (;;) {
      r.skipWsComments();
      if (r.peek() === ']') { r.pos++; return arr; }
      arr.push(readValue(r));
      r.skipWsComments();
      if (r.peek() === ',') { r.pos++; continue; }
      if (r.peek() === ']') { r.pos++; return arr; }
      r.fail('expected , or ] in array');
    }
  }
  if (c === '{') {
    r.pos++;
    const t: TomlTable = {};
    r.skipInline();
    if (r.peek() === '}') { r.pos++; return t; }
    for (;;) {
      const path = readKeyPath(r);
      r.skipInline();
      if (r.peek() !== '=') r.fail('expected =');
      r.pos++;
      assign(r, t, path, readValue(r));
      r.skipInline();
      if (r.peek() === ',') { r.pos++; continue; }
      if (r.peek() === '}') { r.pos++; return t; }
      r.fail('expected , or } in inline table');
    }
  }
  const m = /^[^\s,\]}#]+/.exec(r.s.slice(r.pos, r.pos + 512));
  if (!m) r.fail('expected a value');
  r.pos += m[0].length;
  const tok = m[0];
  if (tok === 'true') return true;
  if (tok === 'false') return false;
  const num = tok.replace(/_/g, '');
  if (/^[+-]?(0|[1-9]\d*)$/.test(num)) return Number(num);
  if (/^[+-]?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(num)) return Number(num);
  if (/^[+-]?inf$/.test(num)) return num.startsWith('-') ? -Infinity : Infinity;
  if (/^[+-]?nan$/.test(num)) return NaN;
  if (/^0x[0-9a-fA-F]+$/.test(num)) return parseInt(num.slice(2), 16);
  return r.fail(`invalid value ${JSON.stringify(tok.slice(0, 40))}`);
}

function descend(r: Reader, root: TomlTable, path: string[]): TomlTable {
  let cur = root;
  for (const k of path) {
    if (k === '__proto__') r.fail('forbidden key');
    const next = Object.prototype.hasOwnProperty.call(cur, k) ? cur[k] : undefined;
    if (next === undefined) { const t: TomlTable = {}; cur[k] = t; cur = t; }
    else if (typeof next === 'object' && !Array.isArray(next)) cur = next;
    else r.fail(`key ${JSON.stringify(k)} is not a table`);
  }
  return cur;
}

function assign(r: Reader, root: TomlTable, path: string[], value: TomlValue): void {
  const parent = descend(r, root, path.slice(0, -1));
  const key = path[path.length - 1];
  if (key === '__proto__') r.fail('forbidden key');
  if (Object.prototype.hasOwnProperty.call(parent, key)) r.fail(`duplicate key ${JSON.stringify(key)}`);
  parent[key] = value;
}

export function parseToml(text: string): TomlTable {
  const r = new Reader(text.replace(/^﻿/, ''));
  const root: TomlTable = {};
  let table = root;
  for (;;) {
    r.skipWsComments();
    if (r.eof) return root;
    if (r.peek() === '[') {
      if (r.s[r.pos + 1] === '[') r.fail('arrays of tables are not supported');
      r.pos++;
      const path = readKeyPath(r);
      r.skipInline();
      if (r.peek() !== ']') r.fail('expected ]');
      r.pos++;
      table = descend(r, root, path);
    } else {
      const path = readKeyPath(r);
      r.skipInline();
      if (r.peek() !== '=') r.fail('expected =');
      r.pos++;
      assign(r, table, path, readValue(r));
    }
    r.skipInline();
    if (r.peek() === '#') { while (!r.eof && r.peek() !== '\n') r.pos++; }
    if (!r.eof && r.peek() !== '\n' && r.peek() !== '\r') r.fail('unexpected text after value');
  }
}
