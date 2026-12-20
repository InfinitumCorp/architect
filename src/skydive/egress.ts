/**
 * Which providers and deciders a caller may pick. Ported from
 * walidboulanouar/freefall src/freefall/safety/egress.py (MIT).
 *
 * A caller can name a provider/decider/live provider, which chooses where
 * screen frames and the microphone go. They are checked against the user's own
 * configuration instead of taking the caller's word. Anything not configured,
 * allow-listed or local (offline, or a self-hosted server on loopback) is
 * refused; it is never replaced by another backend.
 */
import { Config, ConfigError, isLoopback, splitSpec } from './providers/config.js';

export const OFFLINE_DECIDERS = new Set(['local', 'heuristic', 'none', 'fake']);
export const OFFLINE_PROVIDERS = new Set(['fake']);
export const SELF_HOSTED = new Set(['openai-compatible', 'ollama', 'lmstudio', 'vllm', 'nemotron']);
export const OFFLINE_STT = new Set(['fake', 'off']);
export const LOCAL_STT_VENDOR = 'whisper-local';

export type Kind = 'provider' | 'decider' | 'live provider';

/** The user's job choices, with the connection config that holds base URLs. */
export interface EgressSettings {
  config: Config;
  provider: string;
  decider: string;
  liveProvider: string;
  stt: string;
  allowedProviders: string[];
  allowedDeciders: string[];
  /** Jobs the user named themselves (config file, variable or flag). */
  named: Set<string>;
  /** Speech models that run on this computer. */
  localSpeech?: ReadonlySet<string>;
}

function loopbackServer(cfg: EgressSettings, vendor: string): boolean {
  let url: string;
  try { url = cfg.config.baseUrl(vendor); } catch (e) {
    if (e instanceof ConfigError) return false;
    throw e;
  }
  if (!url && vendor === 'nemotron') url = 'http://127.0.0.1:8000/v1';
  try { return isLoopback(new URL(url).hostname); } catch { return false; }
}

/** True when `spec` keeps everything on this computer. */
export function isLocal(kind: Kind | 'decider', spec: string, cfg: EgressSettings): boolean {
  const [vendor, rest] = splitSpec(spec);
  if (kind === 'decider') {
    if (OFFLINE_DECIDERS.has(vendor)) return true;
    if (vendor === 'structured') return !!rest && isLocal('provider', rest, cfg);
    return SELF_HOSTED.has(vendor) && loopbackServer(cfg, vendor);
  }
  if (OFFLINE_PROVIDERS.has(vendor)) return true;
  return SELF_HOSTED.has(vendor) && loopbackServer(cfg, vendor);
}

/** True when speech-to-text `spec` keeps the voice on this computer. */
export function sttIsLocal(spec: string, cfg: EgressSettings): boolean {
  const [vendor] = splitSpec(spec);
  if (OFFLINE_STT.has(vendor) || vendor === LOCAL_STT_VENDOR || cfg.localSpeech?.has(spec)) return true;
  return vendor === 'openai-compatible' && loopbackServer(cfg, vendor);
}

/**
 * The safety check and speech-to-text the user did not name stay on this
 * computer: the offline 'local' checker, and push to talk off. Changes `cfg`;
 * returns what it changed, in plain words.
 */
export function keepUnnamedLocal(cfg: EgressSettings, why: string, voiceHint = '--stt parakeet:v3'): string[] {
  const notes: string[] = [];
  if (!cfg.named.has('decider') && !isLocal('decider', cfg.decider, cfg)) {
    notes.push(`${why}, so the safety check uses the offline 'local' checker instead of ${cfg.decider} (set decider to choose a hosted one)`);
    cfg.decider = 'local';
  }
  if (!cfg.named.has('stt') && !sttIsLocal(cfg.stt, cfg)) {
    notes.push(`${why}, so push to talk does not send your voice to ${cfg.stt}: pick a speech model on this computer (${voiceHint}), or set stt to choose a hosted one`);
    cfg.stt = 'off';
  }
  return notes;
}

/** A planner on this computer keeps every job on it. */
export function keepLocal(cfg: EgressSettings): string[] {
  if (!isLocal('provider', cfg.provider, cfg)) return [];
  return keepUnnamedLocal(cfg, `your model ${cfg.provider} runs on this computer`, 'Settings > Voice, or --stt parakeet:v3');
}

function same(spec: string, allowed: string): boolean {
  if (allowed.trim() === '*') return true;
  const [vendor, rest] = splitSpec(spec);
  const [aVendor, aRest] = splitSpec(allowed);
  if (!aVendor || vendor !== aVendor) return false;
  return !aRest || rest === aRest;
}

/** The specs the user chose for `kind`. */
export function configured(kind: Kind, cfg: EgressSettings): string[] {
  if (kind === 'decider') return [cfg.decider, ...cfg.allowedDeciders];
  if (kind === 'live provider') return [cfg.liveProvider, ...cfg.allowedProviders];
  return [cfg.provider, ...cfg.allowedProviders];
}

/** `spec` if the user configured it or it is local, else throws. */
export function check(kind: Kind, spec: unknown, cfg: EgressSettings): string {
  if (typeof spec !== 'string' || !spec.trim() || spec.length > 256) throw new Error(`invalid ${kind}`);
  const s = spec.trim();
  const allowed = configured(kind, cfg).filter((a) => typeof a === 'string' && a.trim());
  if (allowed.some((a) => same(s, a)) || isLocal(kind, s, cfg)) return s;
  const setting = kind === 'decider' ? 'allowed_deciders' : 'allowed_providers';
  throw new Error(
    `${kind} ${JSON.stringify(s)} is not allowed: a caller can choose only ${allowed.map((a) => JSON.stringify(a)).join(', ')}` +
      ` (add others to ${setting} in your config) or one that stays on this computer`,
  );
}
