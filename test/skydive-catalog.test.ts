import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog } from '../src/skydive/index.js';

const {
  CATALOG_VENDORS, TTL_S, CatalogError, drivesFreefall, Catalog, formatDate, parse, testedIds,
  catalogUrl, fetchCatalog, cachePath, load, toJson,
} = catalog;

let server: Server;
let base = '';
const hits: { path: string; ua: string | undefined; accept: string | undefined; auth: string | undefined }[] = [];
let mode: 'ok' | 'http500' | 'notjson' | 'huge' | 'redirect' = 'ok';

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push({ path: req.url ?? '', ua: req.headers['user-agent'], accept: req.headers.accept, auth: req.headers.authorization });
    if (mode === 'http500') { res.writeHead(503); res.end('down'); return; }
    if (mode === 'redirect') { res.writeHead(302, { location: '/elsewhere' }); res.end(); return; }
    if (mode === 'notjson') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('<html>nope'); return; }
    if (mode === 'huge') { res.writeHead(200); res.end('x'.repeat(17 * 1024 * 1024)); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/openrouter/models') {
      res.end(JSON.stringify({ data: [
        { id: 'zeta/vision', name: 'Zeta', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools'], context_length: 200000 },
        { id: 'alpha/text', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: [] },
        { id: 'beta/tools', name: 'Beta', architecture: { input_modalities: ['image'], output_modalities: ['text'] }, supported_parameters: ['tools', 'temperature'], context_length: '32000' },
        { id: 'imgonly', architecture: { input_modalities: ['image'], output_modalities: ['image'] } },
        { name: 'no id' },
        'garbage',
        { id: 'badctx', architecture: { input_modalities: ['text'] }, context_length: 'not-a-number' },
      ] }));
      return;
    }
    res.end(JSON.stringify({ data: [
      { id: 'v-one', name: 'V One', type: 'language', tags: ['vision', 'tool-use'], modalities: { input: ['text', 'image'], output: ['text'] }, context_window: 128000 },
      { id: 'v-embed', type: 'embedding', tags: ['vision'] },
      { id: 'v-tools', tags: ['tools'], supported_parameters: ['tools'], modalities: { input: ['image'], output: ['text'] } },
      { id: 'v-image-out', tags: ['vision'], modalities: { input: ['image'], output: ['image'] } },
    ] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const dirs: string[] = [];
const cfg = (): { dataDir: string; baseUrl: (v: string) => string } => {
  const d = mkdtempSync(join(tmpdir(), 'skydive-catalog-'));
  dirs.push(d);
  return { dataDir: d, baseUrl: (v: string) => `${base}/${v}` };
};
afterEach(() => {
  mode = 'ok';
  hits.length = 0;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('catalog parsing', () => {
  it('parses openrouter and vercel entries, sorts by id, drops non-driving outputs and bad rows', () => {
    const or = parse('openrouter', { data: [
      { id: 'zeta/vision', name: 'Zeta', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools'], context_length: 200000 },
      { id: 'alpha/text', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: [] },
      { id: 'beta/tools', name: 'Beta', architecture: { input_modalities: ['image'], output_modalities: ['text'] }, supported_parameters: ['tools', 'temperature'], context_length: '32000' },
      { id: 'imgonly', architecture: { input_modalities: ['image'], output_modalities: ['image'] } },
      { name: 'no id' },
      'garbage',
      { id: 'badctx', architecture: { input_modalities: ['text'] }, context_length: 'not-a-number' },
      { id: 'nolist', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: ['tools'] },
    ] });
    expect(or.map((m) => m.id)).toEqual(['alpha/text', 'beta/tools', 'nolist', 'zeta/vision']);
    expect(or.find((m) => m.id === 'zeta/vision')).toEqual({ id: 'zeta/vision', name: 'Zeta', vision: true, tools: true, context: 200000, tested: false });
    expect(or.find((m) => m.id === 'alpha/text')).toMatchObject({ name: 'alpha/text', vision: false, tools: false, context: 0 });
    expect(or.find((m) => m.id === 'beta/tools')).toMatchObject({ vision: true, tools: true, context: 32000 });
    expect(or.find((m) => m.id === 'nolist')).toMatchObject({ vision: false, tools: true });
    expect(or.filter(drivesFreefall).map((m) => m.id)).toEqual(['beta/tools', 'zeta/vision']);

    const ve = parse('vercel', { data: [
      { id: 'v-one', name: 'V One', type: 'language', tags: ['vision', 'tool-use'], modalities: { input: ['text', 'image'], output: ['text'] }, context_window: 128000 },
      { id: 'v-embed', type: 'embedding', tags: ['vision'] },
      { id: 'v-tools', tags: ['tools'], supported_parameters: ['tools'], modalities: { input: ['image'], output: ['text'] } },
      { id: 'v-image-out', tags: ['vision'], modalities: { input: ['image'], output: ['image'] } },
      { id: 'v-plain' },
    ] });
    expect(ve.map((m) => m.id)).toEqual(['v-one', 'v-plain', 'v-tools']);
    expect(ve.find((m) => m.id === 'v-one')).toMatchObject({ vision: true, tools: true, context: 128000 });
    expect(ve.find((m) => m.id === 'v-tools')).toMatchObject({ vision: true, tools: true, context: 0 });
    expect(ve.find((m) => m.id === 'v-plain')).toMatchObject({ name: 'v-plain', vision: false, tools: false, context: 0 });
  });
  it('rejects bodies without a model list and unknown vendors', () => {
    expect(() => parse('openrouter', {})).toThrow(/no model list/);
    expect(() => parse('openrouter', [])).toThrow(CatalogError);
    expect(() => parse('nope', { data: [] })).toThrow(/no public catalog/);
    expect(() => catalogUrl('nope', { baseUrl: () => base })).toThrow(/no public catalog/);
  });
  it('reads tested ids, tolerating missing or malformed files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skydive-tested-'));
    dirs.push(dir);
    expect([...testedIds('openrouter', join(dir, 'missing.json'))]).toEqual([]);
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ models: { openrouter: ['m1', 'm2', 5, null], vercel: 'x' } }));
    expect([...testedIds('openrouter', join(dir, 'a.json'))]).toEqual(['m1', 'm2']);
    expect([...testedIds('vercel', join(dir, 'a.json'))]).toEqual([]);
    writeFileSync(join(dir, 'b.json'), '{"models":[]}');
    expect([...testedIds('openrouter', join(dir, 'b.json'))]).toEqual([]);
    writeFileSync(join(dir, 'c.json'), 'not json');
    expect([...testedIds('openrouter', join(dir, 'c.json'))]).toEqual([]);
    // the shipped file is valid and empty for both vendors
    expect([...testedIds('openrouter')]).toEqual([]);
    expect([...testedIds('vercel')]).toEqual([]);
  });
  it('formats dates, filters and drivesFreefall', () => {
    expect(formatDate(Date.UTC(2026, 11, 21, 9, 5) / 1000)).toBe('2026-12-21 09:05 UTC');
    const cat = new Catalog('openrouter', [
      { id: 'a', name: 'A', vision: true, tools: true, context: 1, tested: false },
      { id: 'b', name: 'B', vision: false, tools: true, context: 1, tested: false },
      { id: 'c', name: 'C', vision: true, tools: false, context: 1, tested: false },
    ], 0, 'network');
    expect(cat.filtered().map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(cat.filtered({ vision: true }).map((m) => m.id)).toEqual(['a', 'c']);
    expect(cat.filtered({ tools: true }).map((m) => m.id)).toEqual(['a', 'b']);
    expect(cat.filtered({ vision: true, tools: true }).map((m) => m.id)).toEqual(['a']);
    expect(CATALOG_VENDORS).toEqual(['openrouter', 'vercel']);
    expect(TTL_S).toBe(86400);
  });
});

describe('catalog fetch and cache', () => {
  it('fetches the public list with only user-agent and accept, no auth', async () => {
    const body = await fetchCatalog(`${base}/openrouter/models`);
    expect((body as { data: unknown[] }).data.length).toBeGreaterThan(0);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toEqual({ path: '/openrouter/models', ua: 'freefall-catalog/1', accept: 'application/json', auth: undefined });
  });
  it('maps HTTP errors, non-JSON, redirects and huge bodies to CatalogError', async () => {
    mode = 'http500';
    await expect(fetchCatalog(`${base}/openrouter/models`)).rejects.toThrow(/HTTP 503 from 127.0.0.1/);
    mode = 'notjson';
    await expect(fetchCatalog(`${base}/openrouter/models`)).rejects.toThrow(/is not JSON/);
    mode = 'redirect';
    await expect(fetchCatalog(`${base}/openrouter/models`)).rejects.toThrow(/is not JSON/);
    mode = 'huge';
    await expect(fetchCatalog(`${base}/openrouter/models`)).rejects.toThrow(/larger than 16 MB/);
  });
  it('loads from the network, writes the cache, then serves from cache until refresh', async () => {
    const c = cfg();
    let now = 1_800_000_000;
    const cat = await load('openrouter', c, { now: () => now });
    expect(cat.source).toBe('network');
    expect(cat.vendor).toBe('openrouter');
    expect(cat.models.map((m) => m.id)).toEqual(['alpha/text', 'beta/tools', 'zeta/vision']);
    expect(cat.fetchedAt).toBe(now);
    expect(cat.date).toBe(formatDate(now));
    expect(hits).toHaveLength(1);
    const path = cachePath(c, 'openrouter');
    expect(path).toBe(join(c.dataDir, 'catalog', 'openrouter.json'));
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    expect(saved.fetched_at).toBe(now);
    expect(saved.models[0]).toEqual({ id: 'alpha/text', name: 'alpha/text', vision: false, tools: false, context: 0 });
    // within 24h: cache, no network
    now += 3600;
    const cached = await load('openrouter', c, { now: () => now });
    expect(cached.source).toBe('cache');
    expect(cached.fetchedAt).toBe(1_800_000_000);
    expect(hits).toHaveLength(1);
    // refresh forces a network fetch
    const refreshed = await load('openrouter', c, { refresh: true, now: () => now });
    expect(refreshed.source).toBe('network');
    expect(refreshed.fetchedAt).toBe(now);
    expect(hits).toHaveLength(2);
    // exactly at TTL: stale -> network
    now += TTL_S;
    const again = await load('openrouter', c, { now: () => now });
    expect(again.source).toBe('network');
    expect(hits).toHaveLength(3);
  });
  it('falls back to stale cache with the failure reason, and fails without cache', async () => {
    const c = cfg();
    let now = 1_800_000_000;
    await load('openrouter', c, { now: () => now });
    mode = 'http500';
    now += TTL_S + 10;
    const stale = await load('openrouter', c, { now: () => now });
    expect(stale.source).toMatch(/^stale cache \(network failed: HTTP 503/);
    expect(stale.fetchedAt).toBe(1_800_000_000);
    expect(stale.models.length).toBe(3);
    // no cache at all: throws
    const c2 = cfg();
    await expect(load('vercel', c2, { now: () => now })).rejects.toThrow(/could not fetch the vercel catalog .* and there is no cached copy/);
    // network error (connection refused) with no cache also throws
    await expect(load('vercel', { dataDir: c2.dataDir, baseUrl: () => 'http://127.0.0.1:1' }, { now: () => now })).rejects.toThrow(CatalogError);
  });
  it('ignores corrupt or invalid caches and reports cache write failures', async () => {
    const c = cfg();
    const path = cachePath(c, 'vercel');
    mkdirSync(join(c.dataDir, 'catalog'), { recursive: true });
    writeFileSync(path, '{broken');
    const now = 1_800_000_000;
    const cat = await load('vercel', c, { now: () => now });
    expect(cat.source).toBe('network');
    expect(cat.models.map((m) => m.id)).toEqual(['v-one', 'v-tools']);
    // cached rows with a string "false" capability are rejected
    writeFileSync(path, JSON.stringify({ fetched_at: now, models: [{ id: 'x', name: 'X', vision: 'false', tools: true, context: 1 }] }));
    const cat2 = await load('vercel', c, { now: () => now });
    expect(cat2.source).toBe('network');
    // tested ids mark matching models
    const dir = mkdtempSync(join(tmpdir(), 'skydive-tested2-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'tested.json'), JSON.stringify({ models: { vercel: ['v-one'] } }));
    const cat3 = await load('vercel', c, { refresh: true, now: () => now, testedPath: join(dir, 'tested.json') });
    expect(cat3.models.find((m) => m.id === 'v-one')!.tested).toBe(true);
    expect(cat3.models.find((m) => m.id === 'v-tools')!.tested).toBe(false);
    // cache write failure is reported but the catalog is still returned
    const blocked = cfg();
    writeFileSync(join(blocked.dataDir, 'catalog'), 'not a directory');
    const cat4 = await load('openrouter', blocked, { now: () => now });
    expect(cat4.source).toBe('network (cache write failed)');
    expect(cat4.models.length).toBe(3);
    expect(existsSync(cachePath(blocked, 'openrouter'))).toBe(false);
  });
  it('toJson shapes the CLI output', () => {
    const cat = new Catalog('openrouter', [
      { id: 'a', name: 'A', vision: true, tools: true, context: 10, tested: true },
    ], 1_800_000_000, 'cache');
    expect(toJson(cat, cat.models)).toEqual({
      vendor: 'openrouter',
      fetched_at: formatDate(1_800_000_000),
      source: 'cache',
      models: [{ id: 'a', name: 'A', vision: true, tools: true, context: 10, tested: true }],
    });
  });
});
