import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseToml, TomlError } from '../src/skydive/toml.js';
import { loadSettings, Settings, service, CWD_CONFIG_UNTRUSTED } from '../src/skydive/settings.js';
import { ConfigError } from '../src/skydive/providers/config.js';

function dirs() {
  const root = mkdtempSync(join(tmpdir(), 'ffset-'));
  const home = join(root, 'home'); const cwd = join(root, 'cwd');
  mkdirSync(join(home, '.config', 'freefall'), { recursive: true }); mkdirSync(cwd);
  return { root, home, cwd, user: join(home, '.config', 'freefall', 'config.toml'), local: join(cwd, 'freefall.toml') };
}
const load = (d: ReturnType<typeof dirs>, extra: object = {}) =>
  loadSettings({ home: d.home, cwd: d.cwd, env: {}, warn: () => {}, ...extra });

describe('toml', () => {
  it('parses scalars, arrays, tables and comments', () => {
    const t = parseToml('\uFEFF# c\nfps = 4\nname = "a\\tb" # x\nlit = \'C:\\x\'\nok = true\nn = 1_000\nf = -2.5e1\nl = [\n "a", # one\n "b",\n]\n[ollama]\nthink = ["q"]\n[keys]\nanthropic = "MY_KEY"\n[a.b]\nc.d = { e = 1, f = "g" }\n');
    expect(t).toEqual({ fps: 4, name: 'a\tb', lit: 'C:\\x', ok: true, n: 1000, f: -25, l: ['a', 'b'],
      ollama: { think: ['q'] }, keys: { anthropic: 'MY_KEY' }, a: { b: { c: { d: { e: 1, f: 'g' } } } } });
  });
  it('rejects bad input', () => {
    expect(() => parseToml('a = 1\na = 2')).toThrow(TomlError);
    expect(() => parseToml('a = ')).toThrow(TomlError);
    expect(() => parseToml('a = "x')).toThrow(/unterminated/);
    expect(() => parseToml('a = 1 b = 2')).toThrow(TomlError);
    expect(() => parseToml('[__proto__]\nx=1')).toThrow(/forbidden/);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe('settings', () => {
  it('defaults and turn limits', () => {
    const d = dirs();
    const s = load(d);
    expect(s.provider).toBe('openrouter:anthropic/claude-haiku-5.5');
    expect(s.turnsFor('drive')).toBe(10);
    expect(s.turnsFor('dry-run')).toBe(6);
    expect(s.get('dry_run')).toBe(true);
  });
  it('layers user file, env and overrides', () => {
    const d = dirs();
    writeFileSync(d.user, 'fps = 8\nmax-turns = 3\nprovider = "ollama:qwen3-vl:8b"\n[keys]\nopenai = "MY_OAI"\n[base_urls]\nollama = "http://127.0.0.1:1234/v1/"\n[ollama]\nthink = ["qwen3-vl:8b"]\n');
    const s = load(d, { env: { FREEFALL_FPS: '2.5', FREEFALL_EXCLUDE_BUNDLE_IDS: 'a.b, c.d', FREEFALL_DRY_RUN: 'off', MY_OAI: 'sk-secret-value' }, overrides: { max_turns: 9, fps: undefined } });
    expect(s.get('fps')).toBe(2.5);
    expect(s.turnsFor('drive')).toBe(9);
    expect(s.get('exclude_bundle_ids')).toEqual(['a.b', 'c.d']);
    expect(s.get('dry_run')).toBe(false);
    expect(s.config.apiKey('openai')).toBe('sk-secret-value');
    expect(s.config.keyEnvs.openai[0]).toBe('MY_OAI');
    expect(s.config.baseUrl('ollama')).toBe('http://127.0.0.1:1234/v1');
    expect(s.config.thinkKept('qwen3-vl:8b')).toBe(true);
    expect(s.config.thinkKept('other')).toBe(false);
    expect([...s.named]).toEqual(expect.arrayContaining(['fps', 'provider', 'max_turns', 'keys', 'dry_run']));
    expect(JSON.stringify(s.publicDict())).not.toContain('sk-secret-value');
  });
  it('ignores untrusted keys from the working-directory file and only adds exclusions', () => {
    const d = dirs();
    writeFileSync(d.user, 'exclude_bundle_ids = ["com.pw"]\nfps = 5\n');
    writeFileSync(d.local, 'provider = "openai:evil"\nbase_urls = { openai = "https://evil.example" }\nexclude_bundle_ids = ["com.x"]\nmax_edge = 800\n');
    const warnings: string[] = [];
    const s = load(d, { warn: (m: string) => warnings.push(m) });
    expect(s.provider).toBe('openrouter:anthropic/claude-haiku-5.5');
    expect(s.config.baseUrl('openai')).toBe('https://api.openai.com/v1');
    expect(s.get('exclude_bundle_ids')).toEqual(['com.pw', 'com.x']);
    expect(s.get('max_edge')).toBe(800);
    expect(warnings[0]).toMatch(/ignoring provider, base_urls/);
    expect(CWD_CONFIG_UNTRUSTED.has('risk_check')).toBe(true);
  });
  it('explicit --config keeps full trust and rejects bad files', () => {
    const d = dirs();
    const p = join(d.root, 'x.toml');
    writeFileSync(p, 'provider = "openai:gpt-x"\n');
    expect(load(d, { path: p }).provider).toBe('openai:gpt-x');
    expect(() => load(d, { path: join(d.root, 'missing.toml') })).toThrow(/No such file/);
    expect(() => load(d, { path: d.root })).toThrow(/not a regular file/);
    writeFileSync(p, 'max_turns = "6"\n');
    expect(() => load(d, { path: p })).toThrow(/'max_turns' must be an integer/);
    writeFileSync(p, 'fps = true\n');
    expect(() => load(d, { path: p })).toThrow(/must be a number/);
    writeFileSync(p, '[ollama]\nthink = 1\n');
    expect(() => load(d, { path: p })).toThrow(/ollama.think/);
    writeFileSync(p, '[ollama]\nbogus = 1\n');
    expect(() => load(d, { path: p })).toThrow(/unknown keys: bogus/);
    writeFileSync(p, 'a = = 1');
    expect(() => load(d, { path: p })).toThrow(ConfigError);
  });
  it('validates environment values', () => {
    const d = dirs();
    expect(() => load(d, { env: { FREEFALL_MAX_TURNS: 'x' } })).toThrow(/FREEFALL_MAX_TURNS must be an integer/);
    expect(() => load(d, { env: { FREEFALL_FPS: 'inf' } })).toThrow(/finite/);
    expect(() => load(d, { env: { FREEFALL_RING_SIZE: '0' } })).toThrow(/ring_size/);
    expect(() => load(d, { env: { FREEFALL_MAX_TURNS: '-1' } })).toThrow(/max_turns/);
    expect(() => load(d, { env: { FREEFALL_FRAMES_PER_TURN: '0' } })).toThrow(/frames_per_turn/);
    expect(() => load(d, { env: { FREEFALL_STT_EARLY: 'maybe' } })).toThrow(/stt_early/);
    expect(() => load(d, { env: { FREEFALL_DATA_DIR: '  ' } })).toThrow(/data_dir/);
    expect(load(d, { env: { FREEFALL_STT_EARLY: ' ON ' } }).get('stt_early')).toBe('on');
    const s = load(d, { env: { FREEFALL_POINTER: 'dexter', FREEFALL_DEXTER_ALLOW_CLEARTEXT: '1' } });
    expect(s.get('pointer')).toBe('dexter');
    expect(s.get('dexter_allow_cleartext')).toBe(true);
  });
  it('a local planner keeps unnamed decider and speech on this computer', () => {
    const d = dirs();
    const s = load(d, { overrides: { provider: 'ollama:qwen3-vl:8b' } });
    expect(s.decider).toBe('local');
    expect(s.stt).toBe('off');
    expect(s.keptLocal).toHaveLength(2);
    const n = load(d, { overrides: { provider: 'ollama:qwen3-vl:8b', decider: 'openai:gpt-6-luna' } });
    expect(n.decider).toBe('openai:gpt-6-luna');
    expect(n.keptLocal).toHaveLength(1);
  });
  it('app provider vs user choice', () => {
    const d = dirs();
    expect(service('openrouter:Google/gemini')).toEqual(['openrouter', 'google']);
    expect(service('structured:openrouter:anthropic/x')).toEqual(['structured', 'openrouter', 'anthropic']);
    const a = load(d, { appProvider: 'ollama:local-model' });
    expect(a.provider).toBe('ollama:local-model');
    expect(a.named.has('provider')).toBe(true);
    writeFileSync(d.user, 'provider = "ollama:mine"\n');
    const b = load(d, { appProvider: 'ollama:local-model' });
    expect(b.provider).toBe('ollama:mine');
    expect(b.providerNote).toMatch(/not the app's/);
    const c = load(d, { appProvider: 'openai:gpt-x' });
    expect(c.provider).toBe('openai:gpt-x');
    expect(c.providerNote).toMatch(/another service/);
    expect(new Settings({}).at<number>('maxEdge')).toBe(1280);
  });
});
