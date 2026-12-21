/**
 * Live model catalogs (OpenRouter, Vercel AI Gateway) filtered to models that
 * can drive Freefall: they take images and call tools.
 * Ported from walidboulanouar/freefall src/freefall/catalog.py (MIT).
 *
 * The catalog request is a plain GET of the public model list: no key, no
 * cookie, no prompt, no screen. It goes to the same host as the provider
 * (`cfg.baseUrl(vendor) + "/models"`), with plain headers so no default header
 * of the model clients can ride along. The result is cached in the profile
 * folder (`dataDir/catalog/<vendor>.json`) with its fetch date for 24 hours;
 * when the network fails, the cache is used whatever its age and its date is
 * shown.
 */
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Config } from './providers/config.js';

export const CATALOG_VENDORS = ['openrouter', 'vercel'] as const;
export type CatalogVendor = (typeof CATALOG_VENDORS)[number];
export const TTL_S = 24 * 3600;
export const TIMEOUT_MS = 15_000;
export const USER_AGENT = 'freefall-catalog/1';
export const MAX_BYTES = 16 * 1024 * 1024;

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogError';
  }
}

export interface Model {
  id: string;
  name: string;
  vision: boolean;
  tools: boolean;
  context: number;
  tested: boolean;
}

export function drivesFreefall(m: Model): boolean {
  return m.vision && m.tools;
}

export class Catalog {
  constructor(
    readonly vendor: string,
    readonly models: Model[],
    /** epoch seconds */
    readonly fetchedAt: number,
    /** network, cache or stale cache, plus any fetch or write failure */
    public source: string,
  ) {}

  /** "YYYY-MM-DD HH:MM UTC" */
  get date(): string {
    return formatDate(this.fetchedAt);
  }

  filtered(opts: { vision?: boolean; tools?: boolean } = {}): Model[] {
    const { vision = false, tools = false } = opts;
    return this.models.filter((m) => (m.vision || !vision) && (m.tools || !tools));
  }
}

export function formatDate(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

// ------------------------------------------------------------------ parsing
function toInt(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return Math.trunc(v);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new TypeError('not a number');
  return Math.trunc(n);
}

function openrouter(entry: Record<string, unknown>): Model | null {
  const arch = (entry.architecture ?? {}) as Record<string, unknown>;
  const inputs = (arch.input_modalities ?? []) as unknown[];
  const outputs = (arch.output_modalities ?? ['text']) as unknown[];
  if (!outputs.includes('text')) return null;
  const params = (entry.supported_parameters ?? []) as unknown[];
  const id = String(entry.id);
  return {
    id,
    name: String(entry.name || id),
    vision: inputs.includes('image'),
    tools: params.includes('tools'),
    context: toInt(entry.context_length),
    tested: false,
  };
}

function vercel(entry: Record<string, unknown>): Model | null {
  if ((entry.type ?? 'language') !== 'language') return null;
  const tags = (entry.tags ?? []) as unknown[];
  const mods = (entry.modalities ?? {}) as Record<string, unknown>;
  if (!((mods.output ?? ['text']) as unknown[]).includes('text')) return null;
  const id = String(entry.id);
  const params = (entry.supported_parameters ?? []) as unknown[];
  return {
    id,
    name: String(entry.name || id),
    vision: tags.includes('vision') || ((mods.input ?? []) as unknown[]).includes('image'),
    tools: tags.includes('tool-use') || params.includes('tools'),
    context: toInt(entry.context_window),
    tested: false,
  };
}

const PARSERS: Record<string, (entry: Record<string, unknown>) => Model | null> = {
  openrouter,
  vercel,
};

export function parse(vendor: string, body: unknown): Model[] {
  const data = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).data : null;
  if (!Array.isArray(data)) throw new CatalogError(`${vendor} catalog: no model list in the answer`);
  const parser = PARSERS[vendor];
  if (!parser) throw new CatalogError(`no public catalog for ${JSON.stringify(vendor)}; pick one of: ${CATALOG_VENDORS.join(', ')}`);
  const out: Model[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (!rec.id) continue;
    let model: Model | null;
    try {
      model = parser(rec);
    } catch {
      continue;
    }
    if (model) out.push(model);
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ------------------------------------------------------------------- tested
export function testedIds(vendor: string, path: string | null = null): Set<string> {
  let data: unknown;
  try {
    const defaultPath = fileURLToPath(new URL('./tested_models.json', import.meta.url));
    data = JSON.parse(readFileSync(path ?? defaultPath, 'utf8'));
  } catch {
    return new Set();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return new Set();
  const models = (data as Record<string, unknown>).models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) return new Set();
  const ids = (models as Record<string, unknown>)[vendor];
  if (!Array.isArray(ids)) return new Set();
  return new Set(ids.filter((i): i is string => typeof i === 'string'));
}

// -------------------------------------------------------------------- fetch
export function catalogUrl(vendor: string, cfg: Pick<Config, 'baseUrl'>): string {
  if (!(CATALOG_VENDORS as readonly string[]).includes(vendor)) {
    throw new CatalogError(`no public catalog for ${JSON.stringify(vendor)}; pick one of: ${CATALOG_VENDORS.join(', ')}`);
  }
  return `${cfg.baseUrl(vendor)}/models`;
}

/**
 * GET the public model list. Only user-agent and accept headers are sent: no
 * key, no cookie. Redirects are not followed; responses over 16 MB are refused.
 */
export async function fetchCatalog(url: string, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const host = safeHost(url);
  let resp: Response;
  try {
    resp = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new CatalogError(`could not fetch from ${host} (${e instanceof Error ? e.name : 'network error'})`);
  }
  if (resp.status >= 400) throw new CatalogError(`HTTP ${resp.status} from ${host}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new CatalogError(`catalog from ${host} is larger than ${MAX_BYTES / 2 ** 20} MB`);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    throw new CatalogError(`catalog from ${host} is not JSON`);
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function cachePath(cfg: { dataDir: string }, vendor: string): string {
  return join(expandHome(cfg.dataDir), 'catalog', `${vendor}.json`);
}

function validCachedModel(row: unknown): row is Omit<Model, 'tested'> {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.trim().length > 0 &&
    typeof r.name === 'string' &&
    typeof r.vision === 'boolean' &&
    typeof r.tools === 'boolean' &&
    typeof r.context === 'number' &&
    Number.isInteger(r.context) &&
    r.context >= 0
  );
}

function readCache(path: string): [number, Model[]] | null {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.models) || !d.models.every(validCachedModel)) return null;
  const fetchedAt = Number(d.fetched_at);
  if (!Number.isFinite(fetchedAt)) return null;
  const models = d.models.map((m) => ({
    id: m.id,
    name: m.name,
    vision: m.vision,
    tools: m.tools,
    context: m.context,
    tested: false,
  }));
  return [fetchedAt, models];
}

function writeCache(path: string, fetchedAt: number, models: Model[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const rows = models.map(({ id, name, vision, tools, context }) => ({ id, name, vision, tools, context }));
  const tmp = join(dirname(path), `.${path.split('/').pop()}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify({ fetched_at: fetchedAt, models: rows }), 'utf8');
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw e;
  }
}

export interface LoadOptions {
  refresh?: boolean;
  now?: () => number;
  fetchImpl?: typeof fetch;
  testedPath?: string | null;
}

/**
 * The catalog for `vendor`: from the cache when under 24 h old (unless
 * `refresh`), else from the network, else the stale cache with its date.
 */
export async function load(vendor: string, cfg: { dataDir: string; baseUrl(vendor: string): string }, opts: LoadOptions = {}): Promise<Catalog> {
  const { refresh = false, now = () => Date.now() / 1000, fetchImpl = fetch, testedPath = null } = opts;
  const url = catalogUrl(vendor, cfg);
  const path = cachePath(cfg, vendor);
  const cached = readCache(path);
  const t = now();
  let cat: Catalog;
  if (cached && !refresh && 0 <= t - cached[0] && t - cached[0] < TTL_S) {
    cat = new Catalog(vendor, cached[1], cached[0], 'cache');
  } else {
    try {
      const models = parse(vendor, await fetchCatalog(url, fetchImpl));
      cat = new Catalog(vendor, models, t, 'network');
      try {
        writeCache(path, t, models);
      } catch {
        cat.source = 'network (cache write failed)';
      }
    } catch (e) {
      const reason = e instanceof CatalogError ? e.message : e instanceof Error ? e.name : String(e);
      if (!cached) throw new CatalogError(`could not fetch the ${vendor} catalog (${reason}) and there is no cached copy`);
      cat = new Catalog(vendor, cached[1], cached[0], `stale cache (network failed: ${reason})`);
    }
  }
  const tested = testedIds(vendor, testedPath);
  for (const m of cat.models) m.tested = tested.has(m.id);
  return cat;
}

/** Shape the app reads (`freefall models --json`). */
export function toJson(cat: Catalog, models: Model[]): Record<string, unknown> {
  return {
    vendor: cat.vendor,
    fetched_at: cat.date,
    source: cat.source,
    models: models.map((m) => ({ ...m })),
  };
}

function expandHome(p: string): string {
  if (p === '~' || p.startsWith('~/')) return join(process.env.HOME ?? '', p.slice(1));
  return p;
}
