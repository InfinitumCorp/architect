/**
 * Session dispatch: the brain's side of the wire protocol. Validates every
 * incoming frame against the v1 schema, tracks the session lifecycle (create,
 * mode/capability negotiation, saved routines, task actions, confirmations),
 * and builds schema-valid brain frames.
 * Ported in structure from walidboulanouar/freefall src/freefall/server/
 * (session.py, dispatch.py, routines.py) (MIT).
 */
import crypto from 'node:crypto';
import { DEFAULT_MODE, MODES, brainFrame, validateBrainEnvelope, validateEnvelope } from './protocol.js';

export const MAX_ROUTINES = 32;
const PLATFORMS = ['macos', 'windows', 'linux'];

export class RoutineError extends Error {}
export interface RoutinePlan {
  steps: Array<Record<string, unknown>>;
  [k: string]: unknown;
}
export type Routines = Map<string, RoutinePlan>;

const routineKey = (name: string) => name.split(/\s+/).filter(Boolean).join(' ').toLowerCase();

/** Build the session's named routines from a `routines.set` payload. */
export function routineCatalog(data: { routines?: unknown }): Routines {
  const rows = data.routines;
  if (!Array.isArray(rows)) throw new RoutineError('routines: expected a list of named routines');
  if (rows.length > MAX_ROUTINES) throw new RoutineError(`routines: at most ${MAX_ROUTINES} named routines (this set has ${rows.length})`);
  const out: Routines = new Map();
  const first = new Map<string, number>();
  rows.forEach((row, i) => {
    const pos = i + 1;
    const where = `routine ${pos}`;
    const keys = row && typeof row === 'object' ? Object.keys(row).sort() : [];
    if (keys.join(',') !== 'name,plan') throw new RoutineError(`${where}: expected exactly name and plan`);
    const { name, plan } = row as { name: unknown; plan: unknown };
    if (typeof name !== 'string' || !routineKey(name) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) {
      throw new RoutineError(`${where}: the name must be printable text with at least one word`);
    }
    if (name.length > 80) throw new RoutineError(`${where}: the name is ${name.length} characters; at most 80`);
    const key = routineKey(name);
    if (first.has(key)) throw new RoutineError(`${where} ('${name}'): the name is already used by routine ${first.get(key)}`);
    first.set(key, pos);
    if (!plan || typeof plan !== 'object' || !Array.isArray((plan as RoutinePlan).steps)) {
      throw new RoutineError(`${where} ('${name}'): the plan needs a list of steps`);
    }
    out.set(key, plan as RoutinePlan);
  });
  return out;
}

/** `run <name>` -> the routine, or null. A trailing period (speech) is forgiven. */
export function matchRoutine(routines: Routines, text: string, exact = false): RoutinePlan | null {
  const k = routineKey(text);
  const sp = k.indexOf(' ');
  if (sp < 0 || k.slice(0, sp) !== 'run') return null;
  const name = k.slice(sp + 1);
  if (exact || routines.has(name)) return routines.get(name) ?? null;
  return routines.get(name.replace(/\.$/, '')) ?? null;
}

export interface SessionState {
  id: string | null;
  created: boolean;
  mode: string;
  modes: string[];
  capabilities: string[];
  platform: string | null;
  confirmations: boolean;
  capture: 'screen' | 'app';
  targetApp: string | null;
  routines: Routines;
  routinesEnabled: boolean;
  pendingConfirms: Set<string>;
  tasks: Map<string, 'active' | 'dismissed' | 'finished'>;
}

export type Outgoing = ReturnType<typeof brainFrame>;

export interface BrainIdentity {
  brain?: string;
  provider?: string | null;
  decider?: string | null;
  stt?: string | null;
  voiceLocal?: boolean;
  /** Shared owner token: when the client sends owner_nonce, the brain proves it holds it. */
  ownerToken?: string;
}

/** hex HMAC-SHA256(owner token, "freefall owner brain\n" + owner_nonce). */
export function ownerProof(ownerToken: string, nonce: string): string {
  return crypto.createHmac('sha256', ownerToken).update('freefall owner brain\n' + nonce).digest('hex');
}

export interface DispatchHooks {
  onText?: (text: string, state: SessionState, routineOnly: boolean) => void | Promise<void>;
  onConfirm?: (confirmId: string, approved: boolean) => void;
  onNack?: (data: Record<string, any>) => void;
}

/** Brain-side protocol endpoint for one session. */
export class SessionDispatch {
  readonly state: SessionState;
  constructor(
    private readonly sessionId: string,
    private readonly hooks: DispatchHooks = {},
    private readonly identity: BrainIdentity = {},
  ) {
    this.state = {
      id: null, created: false, mode: DEFAULT_MODE, modes: [], capabilities: [], platform: null,
      confirmations: true, capture: 'screen', targetApp: null, routines: new Map(), routinesEnabled: false,
      pendingConfirms: new Set(), tasks: new Map(),
    };
  }

  private err(code: string, message: string): Outgoing {
    return this.out('error', { code, message });
  }
  private out(type: string, data: Record<string, unknown>): Outgoing {
    const f = brainFrame(type, data, this.state.id ?? this.sessionId);
    const v = validateBrainEnvelope(f);
    if (!v.ok) throw new Error(`brain produced an invalid ${type} frame: ${v.errors.join('; ')}`);
    return f;
  }

  /** Ask the client to confirm a command; the reply arrives as `confirm.reply`. */
  confirmRequest(confirmId: string, data: Record<string, unknown>): Outgoing {
    this.state.pendingConfirms.add(confirmId);
    return this.out('confirm.request', { confirm_id: confirmId, ...data });
  }

  /** Handle one text frame (a JSON string or parsed value); returns the frames to send back. */
  async handle(frameIn: string | unknown): Promise<Outgoing[]> {
    let frame: any = frameIn;
    if (typeof frameIn === 'string') {
      try {
        frame = JSON.parse(frameIn);
      } catch {
        return [this.err('bad_json', 'the frame is not valid JSON')];
      }
    }
    const v = validateEnvelope(frame);
    if (!v.ok) return [this.err('bad_frame', v.errors.slice(0, 3).join('; '))];
    const { type, data } = frame as { type: string; data: Record<string, any> };
    const s = this.state;

    if (type === 'session.create') {
      if (s.created) return [this.err('already_created', 'session.create was already sent')];
      if (!(data.modes as string[]).includes(data.mode)) return [this.err('bad_mode', `mode ${data.mode} is not in the client's modes`)];
      if (!MODES.includes(data.mode)) return [this.err('bad_mode', `unknown mode ${data.mode}`)];
      s.created = true;
      s.id = this.sessionId;
      s.mode = data.mode ?? DEFAULT_MODE;
      s.modes = data.modes;
      s.capabilities = data.capabilities ?? [];
      s.platform = PLATFORMS.includes(data.platform) ? data.platform : null;
      s.confirmations = data.confirmations !== false;
      s.capture = data.capture ?? (data.target_app ? 'app' : 'screen');
      s.targetApp = data.target_app ?? null;
      s.routinesEnabled = s.capabilities.includes('routines');
      const id = this.identity;
      const created: Record<string, unknown> = {
        session: this.sessionId,
        brain: id.brain ?? 'skydive/0.1',
        provider: id.provider ?? null,
        decider: id.decider ?? null,
        stt: id.stt ?? null,
        routines: s.routinesEnabled,
        voice_local: id.voiceLocal === true,
      };
      if (id.ownerToken && typeof data.owner_nonce === 'string') created.owner_proof = ownerProof(id.ownerToken, data.owner_nonce);
      return [this.out('session.created', created)];
    }
    if (!s.created) return [this.err('no_session', 'send session.create first')];

    switch (type) {
      case 'routines.set':
        if (!s.routinesEnabled) return [this.err('no_routines', 'the client did not advertise the routines capability')];
        try {
          s.routines = routineCatalog(data);
        } catch (e) {
          return [this.err('bad_routines', (e as Error).message)];
        }
        return [];
      case 'input.text.append':
        await this.hooks.onText?.(String(data.text ?? ''), s, data.routine_only === true);
        return [];
      case 'confirm.reply':
        if (!s.pendingConfirms.delete(data.confirm_id)) return [this.err('unknown_confirm', 'no such pending confirmation')];
        this.hooks.onConfirm?.(data.confirm_id, data.approved === true);
        return [];
      case 'computer.input.nack':
        this.hooks.onNack?.(data);
        return [];
      case 'task.activate':
      case 'task.dismiss':
      case 'task.finish': {
        const id = String(data.task_id ?? data.id ?? '');
        s.tasks.set(id, type === 'task.activate' ? 'active' : type === 'task.dismiss' ? 'dismissed' : 'finished');
        return [];
      }
      default:
        return [];
    }
  }
}
