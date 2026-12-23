/**
 * Provider configuration: key lookup from the environment, base URLs and the
 * base-URL safety check. Ported from walidboulanouar/freefall
 * src/freefall/config.py (MIT). Keys are never stored, only read at call time.
 */
import { isIP } from 'node:net';

export const DEFAULT_KEY_ENVS: Record<string, string[]> = {
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  vercel: ['AI_GATEWAY_API_KEY'],
  'openai-compatible': ['OPENAI_COMPATIBLE_API_KEY'],
  ollama: ['OLLAMA_API_KEY'],
};

export const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com',
  vercel: 'https://ai-gateway.vercel.sh/v1',
  ollama: 'http://localhost:11434/v1',
  lmstudio: 'http://localhost:1234/v1',
  vllm: 'http://localhost:8000/v1',
  'openai-compatible': 'http://localhost:8000/v1',
};

export class ConfigError extends Error {
  constructor(message: string) { super(message); this.name = 'ConfigError'; }
}

/** Expand an IPv6 literal (already validated by isIP) into 8 numeric 16-bit groups. */
function expandIPv6(addr: string): number[] | null {
  let a = addr.split('%')[0];
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (v4) {
    const [o1, o2, o3, o4] = v4.slice(1).map(Number);
    a = a.slice(0, v4.index) + ((o1 << 8) | o2).toString(16) + ':' + ((o3 << 8) | o4).toString(16);
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const parts = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  const nums = parts.map((p) => parseInt(p, 16));
  return nums.length === 8 && nums.every((n) => Number.isFinite(n)) ? nums : null;
}

export function isLoopback(host: string | null | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (name === 'localhost') return true;
  const kind = isIP(name);
  if (kind === 4) return name.startsWith('127.');
  if (kind === 6) {
    const g = expandIPv6(name);
    if (!g) return false;
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1 in any spelling
    // IPv4-mapped (::ffff:a.b.c.d / ::ffff:7f00:1): first octet is the high byte of group 6.
    return g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff && (g[6] >> 8) === 127;
  }
  return false;
}

/** Throw for a provider URL that would leak keys or screenshots. Never echoes the URL. */
export function checkBaseUrl(vendor: string, url: string, env: NodeJS.ProcessEnv = process.env): void {
  let u: URL;
  try { u = new URL(url); } catch { throw new ConfigError(`base URL for '${vendor}' is not a valid URL`); }
  if (u.username || u.password) throw new ConfigError(`base URL for '${vendor}' must not contain credentials`);
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
    throw new ConfigError(`base URL for '${vendor}' must be an http:// or https:// URL`);
  }
  if (u.protocol === 'http:' && !isLoopback(u.hostname) && env.FREEFALL_ALLOW_CLEARTEXT_BASE_URL !== '1') {
    throw new ConfigError(
      `base URL for '${vendor}' uses cleartext http:// to '${u.hostname}', which would send keys and screenshots unencrypted; use https://, an SSH tunnel to a local port, or set FREEFALL_ALLOW_CLEARTEXT_BASE_URL=1`,
    );
  }
}

/** "openrouter:google/gemini-2.5-flash" -> ["openrouter", "google/gemini-2.5-flash"]. */
export function splitSpec(spec: string): [string, string] {
  const i = spec.indexOf(':');
  if (i < 0) return [spec.trim().toLowerCase(), ''];
  return [spec.slice(0, i).trim().toLowerCase(), spec.slice(i + 1).trim()];
}

export class Config {
  keyEnvs: Record<string, string[]>;
  baseUrls: Record<string, string>;
  reasoningEffort = '';
  /** `true`, or the list of Ollama models that keep thinking on. */
  ollamaThink: boolean | string[] = false;
  env: NodeJS.ProcessEnv;

  constructor(opts: { env?: NodeJS.ProcessEnv; keyEnvs?: Record<string, string[]>; baseUrls?: Record<string, string>; reasoningEffort?: string } = {}) {
    this.env = opts.env ?? process.env;
    this.keyEnvs = Object.fromEntries(Object.entries({ ...DEFAULT_KEY_ENVS, ...opts.keyEnvs }).map(([k, v]) => [k, [...v]]));
    this.baseUrls = { ...DEFAULT_BASE_URLS, ...opts.baseUrls };
    this.reasoningEffort = opts.reasoningEffort ?? '';
  }

  apiKey(vendor: string): string | null {
    for (const name of (Object.hasOwn(this.keyEnvs, vendor) ? this.keyEnvs[vendor] : [])) {
      const v = this.env[name];
      if (v) return v;
    }
    return null;
  }

  /** Name of the env var that supplies the key (never the value). */
  apiKeySource(vendor: string): string | null {
    for (const name of (Object.hasOwn(this.keyEnvs, vendor) ? this.keyEnvs[vendor] : [])) if (this.env[name]) return name;
    return null;
  }

  baseUrlUnchecked(vendor: string): string {
    const env = this.env[`FREEFALL_${vendor.toUpperCase().replace(/-/g, '_')}_BASE_URL`];
    return (env || (Object.hasOwn(this.baseUrls, vendor) ? this.baseUrls[vendor] : "") || '').replace(/\/+$/, '');
  }

  baseUrl(vendor: string): string {
    const url = this.baseUrlUnchecked(vendor);
    if (url) checkBaseUrl(vendor, url, this.env);
    return url;
  }

  thinkKept(model: string): boolean {
    return Array.isArray(this.ollamaThink) ? this.ollamaThink.includes(model) : this.ollamaThink === true;
  }
}
