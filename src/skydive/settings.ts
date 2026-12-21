/**
 * Typed Freefall settings from TOML + environment + overrides. Ported from
 * walidboulanouar/freefall src/freefall/config.py (MIT).
 *
 * Lookup order (later wins): defaults, ~/.config/freefall/config.toml,
 * ./freefall.toml, environment (FREEFALL_*), overrides. The working-directory
 * file may not set keys, endpoints or safety settings (CWD_CONFIG_UNTRUSTED).
 * API keys are never stored: settings only name the env var that holds each key.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { Config, ConfigError, splitSpec } from './providers/config.js';
import { keepLocal, type EgressSettings } from './egress.js';
import { rememberEnv } from './redact.js';
import { parseToml, type TomlTable } from './toml.js';

export const MAX_CONFIG_BYTES = 1024 * 1024;
export const DEFAULT_MAX_TURNS = 6;
export const DRIVE_MAX_TURNS = 10;

export const FREEFALL_ENVS: Record<string, string> = {
  FREEFALL_POINTER: 'pointer',
  FREEFALL_DEXTER_URL: 'dexter_url',
  FREEFALL_POINTER_GUARD_BOX: 'pointer_guard_box',
  FREEFALL_DEXTER_ALLOW_CLEARTEXT: 'dexter_allow_cleartext',
};

/** Settings a ./freefall.toml (which can ride along with a cloned repo) may not set. */
export const CWD_CONFIG_UNTRUSTED: ReadonlySet<string> = new Set([
  'base_urls', 'keys', 'key_envs', 'decider', 'allowed_providers', 'allowed_deciders',
  'risk_check', 'risk_threshold', 'risk_timeout_s', 'risk_fast_path', 'confirmations',
  'drive_allowed', 'pointer', 'dexter_url', 'dexter_allow_cleartext', 'codex_bin',
  'provider', 'stt', 'stt_early', 'live_provider', 'grounder', 'data_dir', 'runs_dir',
  'log_sessions', 'display', 'pointer_guard_box', 'app_notes', 'reasoning_effort',
]);

type Scalar = string | number | boolean | string[];

/** Defaults, snake_case as in the config file. Integer vs float is tracked in INT_FIELDS. */
export function defaultSettings(): Record<string, Scalar> {
  return {
    provider: 'openrouter:anthropic/claude-haiku-5.5',
    decider: 'openai:gpt-6-luna',
    dry_run: true,
    max_edge: 1280, fps: 4.0, jpeg_quality: 70, change_threshold: 1.5, heartbeat_s: 2.0,
    ring_size: 8, display: 0, exclude_bundle_ids: [] as string[],
    max_turns: 0, max_seconds: 120.0, max_tokens: 600, frames_per_turn: 1,
    app_response_timeout_s: 1.5, coordinate_space: 'auto',
    risk_threshold: 0.6, risk_timeout_s: 2.5, risk_check: 'mutating', risk_fast_path: true,
    confirmations: true, allowed_providers: [] as string[], allowed_deciders: [] as string[],
    drive_allowed: false,
    pointer: '', dexter_url: '', pointer_max_seconds: 20.0, pointer_max_presses: 2,
    pointer_guard_box: '', dexter_allow_cleartext: false,
    stt: 'openai:gpt-4o-mini-transcribe', stt_language: '', partial_every_s: 1.0, stt_early: 'auto',
    live_provider: 'gemini-live:gemini-live-1',
    grounder: 'gemini-computer-use:gemini-3.5-flash-lite', live_silence_ms: 300,
    codex_bin: '', codex_effort: 'low', reasoning_effort: '',
    runs_dir: 'runs', log_sessions: false, data_dir: resolve(homedir(), '.freefall'), app_notes: true,
  };
}

const INT_FIELDS: ReadonlySet<string> = new Set([
  'max_edge', 'jpeg_quality', 'ring_size', 'display', 'max_turns', 'max_tokens', 'frames_per_turn',
  'pointer_max_presses', 'live_silence_ms',
]);

const INTERNAL = new Set(['named', 'kept_local', 'provider_note']);

function camel(s: string): string { return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()); }

function describe(v: unknown): string {
  return typeof v === 'string' ? `'${v}'` : JSON.stringify(v) ?? String(v);
}

function kindOf(current: unknown, key: string): { expected: string; ok: (v: unknown) => boolean } {
  if (typeof current === 'boolean') return { expected: 'a boolean', ok: (v) => typeof v === 'boolean' };
  if (typeof current === 'number') {
    return INT_FIELDS.has(key)
      ? { expected: 'an integer', ok: (v) => typeof v === 'number' && Number.isInteger(v) }
      : { expected: 'a number', ok: (v) => typeof v === 'number' };
  }
  if (typeof current === 'string') return { expected: 'a string', ok: (v) => typeof v === 'string' };
  return { expected: 'a list of strings', ok: (v) => Array.isArray(v) && v.every((i) => typeof i === 'string') };
}

function checked(key: string, current: Scalar, value: unknown): Scalar {
  const k = kindOf(current, key);
  if (!k.ok(value)) throw new ConfigError(`config '${key}' must be ${k.expected}, got ${describe(value)}`);
  return value as Scalar;
}

function checkedOllama(value: unknown): { think?: boolean | string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConfigError(`config 'ollama' must be a table, got ${describe(value)}`);
  }
  const t = value as Record<string, unknown>;
  const think = 'think' in t ? t.think : false;
  if (!(typeof think === 'boolean' || (Array.isArray(think) && think.every((m) => typeof m === 'string')))) {
    throw new ConfigError(`config 'ollama.think' must be true, false or a list of model names, got ${describe(think)}`);
  }
  const unknown = Object.keys(t).filter((k) => k !== 'think').sort();
  if (unknown.length) throw new ConfigError(`config 'ollama' has unknown keys: ${unknown.join(', ')}`);
  return { think: think as boolean | string[] };
}

/** One planner service: equal for two specs only when they reach the same company. */
const ROUTING_VENDORS = new Set(['openrouter', 'vercel']);
const WRAPPING_VENDORS: Record<string, string> = { structured: 'structured', jev: 'jev', typesafe: 'jev' };

export function service(spec: string): string[] {
  const [vendor, rest] = splitSpec(spec);
  if (vendor in WRAPPING_VENDORS) {
    return [WRAPPING_VENDORS[vendor], ...(rest.includes(':') ? service(rest) : [])];
  }
  if (ROUTING_VENDORS.has(vendor)) {
    const i = rest.indexOf('/');
    return [vendor, (i >= 0 ? rest.slice(0, i) : rest).trim().toLowerCase()];
  }
  return [vendor];
}

export class Settings implements EgressSettings {
  values: Record<string, Scalar> = defaultSettings();
  config: Config;
  named = new Set<string>();
  keptLocal: string[] = [];
  providerNote = '';
  ollama: { think?: boolean | string[] } = {};

  constructor(readonly env: NodeJS.ProcessEnv = process.env) {
    this.config = new Config({ env });
  }

  get provider(): string { return this.values.provider as string; }
  set provider(v: string) { this.values.provider = v; }
  get decider(): string { return this.values.decider as string; }
  set decider(v: string) { this.values.decider = v; }
  get liveProvider(): string { return this.values.live_provider as string; }
  get stt(): string { return this.values.stt as string; }
  set stt(v: string) { this.values.stt = v; }
  get allowedProviders(): string[] { return this.values.allowed_providers as string[]; }
  get allowedDeciders(): string[] { return this.values.allowed_deciders as string[]; }

  get<T extends Scalar = Scalar>(key: string): T { return this.values[key] as T; }
  /** camelCase accessor, e.g. `s.at('maxTurns')`. */
  at<T extends Scalar = Scalar>(name: string): T {
    for (const k of Object.keys(this.values)) if (camel(k) === name) return this.values[k] as T;
    throw new Error(`unknown setting ${name}`);
  }

  setKeyEnv(vendor: string, envName: string): void {
    rememberEnv(envName); // its value is scrubbed from provider errors
    const envs = this.config.keyEnvs[vendor] ?? (this.config.keyEnvs[vendor] = []);
    const i = envs.indexOf(envName);
    if (i >= 0) envs.splice(i, 1);
    envs.unshift(envName);
  }

  /** Turn limit for a run in `mode`: the user's max_turns wins, else Drive gets more turns. */
  turnsFor(mode: string): number {
    const n = this.values.max_turns as number;
    if (n > 0) return n;
    return mode === 'drive' ? DRIVE_MAX_TURNS : DEFAULT_MAX_TURNS;
  }

  /** Settings for logs: env var names only, never values. */
  publicDict(): Record<string, unknown> {
    return {
      ...this.values,
      key_envs: this.config.keyEnvs,
      base_urls: this.config.baseUrls,
      ollama: this.ollama,
      named: [...this.named].sort(),
      kept_local: this.keptLocal,
      provider_note: this.providerNote,
    };
  }

  /** Set what `data` names; returns the settings it set. */
  apply(data: Record<string, unknown>): Set<string> {
    const applied = new Set<string>();
    for (const [rawKey, value] of Object.entries(data)) {
      const key = rawKey.replace(/-/g, '_');
      const known = key in this.values && !INTERNAL.has(key);
      if (known || key === 'keys' || key === 'ollama' || key === 'base_urls' || key === 'key_envs') {
        if (key !== 'base_urls' && key !== 'key_envs') applied.add(key);
      }
      if (key === 'keys' || key === 'base_urls') {
        if (typeof value !== 'object' || value === null || Array.isArray(value)
          || !Object.values(value).every((v) => typeof v === 'string')) {
          throw new ConfigError(`config '${key}' must be a table of strings`);
        }
        if (key === 'keys') for (const [vendor, name] of Object.entries(value)) this.setKeyEnv(vendor, name as string);
        else Object.assign(this.config.baseUrls, value);
        if (key === 'base_urls') applied.add(key);
        else applied.add('keys');
      } else if (key === 'ollama') {
        Object.assign(this.ollama, checkedOllama(value));
        this.config.ollamaThink = this.ollama.think ?? false;
      } else if (known) {
        this.values[key] = checked(key, this.values[key], value);
      }
    }
    return applied;
  }
}

function coerce(current: Scalar, raw: string, env: string, key: string): Scalar {
  if (typeof current === 'boolean') return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
  if (typeof current === 'number') {
    const t = raw.trim();
    if (INT_FIELDS.has(key)) {
      if (!/^[+-]?\d+$/.test(t)) throw new ConfigError(`${env} must be an integer, got '${raw}'`);
      return parseInt(t, 10);
    }
    if (/^[+-]?(inf|infinity|nan)$/i.test(t)) throw new ConfigError(`${env} must be a finite number, got '${raw}'`);
    if (t === '' || Number.isNaN(Number(t))) throw new ConfigError(`${env} must be a number, got '${raw}'`);
    const n = Number(t);
    if (!Number.isFinite(n)) throw new ConfigError(`${env} must be a finite number, got '${raw}'`);
    return n;
  }
  if (Array.isArray(current)) return raw.split(',').map((p) => p.trim()).filter(Boolean);
  return raw;
}

export const CWD_CONFIG = 'freefall.toml';

export function configPaths(home: string = homedir()): string[] {
  return [resolve(home, '.config', 'freefall', 'config.toml'), CWD_CONFIG];
}

function dropUntrusted(data: TomlTable, warn: (m: string) => void): TomlTable {
  const dropped = Object.keys(data).filter((k) => CWD_CONFIG_UNTRUSTED.has(k.replace(/-/g, '_')));
  if (dropped.length) {
    warn(`warning: ignoring ${dropped.join(', ')} from ./freefall.toml (a working-directory config may not change keys, endpoints or safety checks; use the user config or --config)`);
  }
  return Object.fromEntries(Object.entries(data).filter(([k]) => !dropped.includes(k)));
}

/** A working-directory config may hide more apps from capture, never fewer. */
function onlyAddsExclusions(s: Settings, data: TomlTable): TomlTable {
  const out: TomlTable = {};
  for (const [key, value] of Object.entries(data)) {
    if (key.replace(/-/g, '_') === 'exclude_bundle_ids') {
      const trusted = s.values.exclude_bundle_ids as string[];
      const more = checked('exclude_bundle_ids', trusted, value) as string[];
      out[key] = [...trusted, ...more.filter((b) => !trusted.includes(b))];
    } else out[key] = value;
  }
  return out;
}

/** The app's planner choice against the one the user wrote: same service, the user's model wins. */
export function appProvider(s: Settings, app: string, userNamed: boolean): void {
  if (userNamed && service(s.provider).join('\0') === service(app).join('\0')) {
    if (s.provider !== app) s.providerNote = `planner ${s.provider} from your config file or environment, not the app's ${app}`;
    return;
  }
  if (userNamed && s.provider !== app) {
    s.providerNote = `your config file or environment names planner ${s.provider}, but the app chose ${app} on another service, so the app's choice is used (change it in Settings > Models)`;
  }
  s.provider = app;
}

export interface LoadOptions {
  path?: string | null;
  overrides?: Record<string, unknown>;
  appProvider?: string | null;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Working directory whose freefall.toml is read as the untrusted CWD config. */
  cwd?: string;
  warn?: (message: string) => void;
}

export function loadSettings(opts: LoadOptions = {}): Settings {
  const env = opts.env ?? process.env;
  const warn = opts.warn ?? ((m: string) => { process.stderr.write(`${m}\n`); });
  const s = new Settings(env);
  const named = new Set<string>();
  const explicit = opts.path != null;
  const cwdFile = resolve(opts.cwd ?? process.cwd(), CWD_CONFIG);
  const paths = explicit
    ? [resolve(opts.path as string)]
    : [resolve(opts.home ?? homedir(), '.config', 'freefall', 'config.toml'), cwdFile];
  for (const p of paths) {
    let isFile = false;
    try { isFile = statSync(p).isFile(); } catch { isFile = false; }
    if (!isFile) {
      if (!explicit) continue;
      if (existsSync(p)) throw new ConfigError(`cannot read config ${p}: not a regular file`);
      throw new ConfigError(`cannot read config ${p}: No such file or directory`);
    }
    if (statSync(p).size > MAX_CONFIG_BYTES) throw new ConfigError(`cannot read config ${p}: larger than ${MAX_CONFIG_BYTES} bytes`);
    try {
      let data = parseToml(readFileSync(p, 'utf8'));
      if (!explicit && p === cwdFile) data = onlyAddsExclusions(s, dropUntrusted(data, warn));
      for (const k of s.apply(data)) named.add(k);
    } catch (e) {
      if (e instanceof ConfigError && e.message.startsWith('config ')) {
        throw new ConfigError(`cannot read config ${p}: ${e.message}`);
      }
      throw new ConfigError(`cannot read config ${p}: ${(e as Error).message}`);
    }
  }
  for (const key of Object.keys(s.values)) {
    const name = `FREEFALL_${key.toUpperCase()}`;
    const raw = env[name];
    if (raw !== undefined) {
      s.values[key] = coerce(s.values[key], raw, name, key);
      named.add(key);
    }
  }
  for (const [name, key] of Object.entries(FREEFALL_ENVS)) {
    const raw = env[name];
    if (raw) { s.values[key] = coerce(s.values[key], raw, name, key); named.add(key); }
  }
  if (opts.overrides) {
    const o = Object.fromEntries(Object.entries(opts.overrides).filter(([, v]) => v !== null && v !== undefined));
    for (const k of s.apply(o)) named.add(k);
  }
  if (opts.appProvider && !opts.overrides?.provider) {
    appProvider(s, opts.appProvider, named.has('provider'));
    named.add('provider');
  }
  s.named = named;
  if (!(s.get<string>('data_dir')).trim()) throw new ConfigError('data_dir cannot be blank (check FREEFALL_DATA_DIR or the config file)');
  if (!(s.get<string>('runs_dir')).trim()) throw new ConfigError('runs_dir cannot be blank (check --runs-dir, FREEFALL_RUNS_DIR or the config file)');
  if (s.get<number>('ring_size') < 1) {
    throw new ConfigError(`ring_size must be between 1 and ${Number.MAX_SAFE_INTEGER} (check FREEFALL_RING_SIZE or the config file)`);
  }
  if (s.get<number>('max_turns') < 0) {
    throw new ConfigError('max_turns must be 0 (the mode\'s default) or more (check --max-turns, FREEFALL_MAX_TURNS or the config file)');
  }
  if (s.get<number>('frames_per_turn') < 1) {
    throw new ConfigError('frames_per_turn must be at least 1 (check FREEFALL_FRAMES_PER_TURN or the config file)');
  }
  const early = (s.get<string>('stt_early') || 'auto').trim().toLowerCase();
  if (!['auto', 'on', 'off'].includes(early)) {
    throw new ConfigError(`stt_early must be auto, on or off, not '${s.get<string>('stt_early')}' (check FREEFALL_STT_EARLY or the config file)`);
  }
  s.values.stt_early = early;
  s.keptLocal = keepLocal(s);
  return s;
}
