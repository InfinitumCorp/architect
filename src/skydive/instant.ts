/**
 * Instant commands: a small English grammar matched before any model call.
 * Ported from walidboulanouar/freefall src/freefall/instant.py (MIT).
 *
 * A match becomes ordinary command lines which the session runs through the
 * safety gate exactly like lines a model wrote. Anything else (including a
 * phrase that only looks like one) returns null and goes to the model.
 */
import { parseCombo } from './keys.js';
import { quote, MAX_TYPE_CHARS, MAX_OPEN_CHARS as MAX_LINK_CHARS } from './commands.js';
import { instantLink, linkError } from './openLinks.js';
import { resolvePlatform } from './prompt.js';

export const REPEAT_WINDOW_S = 15.0;
export const NOTCH_PX = 120;
export const DEFAULT_NOTCHES = 3;
export const MAX_NOTCHES = 30;
export const MAX_OPEN_CHARS = 60;
export const PAGE_FRACTION = 0.85;
export const MAX_PAGES = 10;

const TASKY = /\b(and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)\b|[,;:!?]/i;
const ARTICLE = /^(a|an|the|my|some|this|that|new)\b/i;
const OPEN_NAME = /^[\p{L}\p{N}_ .'&+~/-]+$/u;
const POLITE = /^(?:(?:please\s+|hey\s+freefall[,\s]+|freefall[,\s]+|can you\s+|could you\s+))+/i;
const PLEASE_SUFFIX = /\splease[.!]*$/i;
const SCROLL =
  /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,3})(?:\s+(?:times|notches|steps|lines))?|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$/i;
const NUM: Record<string, number> = { a: 1, one: 1, '1': 1, two: 2, three: 3, four: 4, five: 5 };
const PAGE_SCROLL =
  /^(?:scroll|go|move)\s+(up|down)\s+(?:by\s+)?(?:(half)\s+(?:a\s+|of\s+a\s+)?|(a|one|two|three|four|five|\d{1,2})\s+(?:full\s+|whole\s+|entire\s+)?)(?:page|screen)s?$/i;
const PAGE_KEY = /^page\s+(up|down)$/i;
const ANOTHER_PAGE = /^(?:another|one\s+more|next)\s+(?:full\s+)?(?:page|screen)$|^another(?:\s+one)?$/i;
const TAB = /^(?:(?:go|switch)\s+to\s+)?(?:the\s+)?(next|previous|prev)\s+tab$/i;
const ZOOM = /^zoom\s+(in|out)$/i;
const CLICK = /^(?:(double|right)[\s-]+)?click(?:\s+(?:here|there|it|that))?$/i;

const SHORTCUT_PHRASES: Record<string, string> = {
  find:
    'find|find\\s+(?:on|in)\\s+(?:this\\s+|the\\s+)?page|(?:open|show)\\s+(?:the\\s+)?find(?:\\s+bar)?' +
    '|search\\s+(?:on\\s+)?(?:this|the)\\s+page' +
    '|abr[ea]\\s+(?:la\\s+)?barra\\s+de\\s+b[uú]squeda|buscar\\s+en\\s+(?:la|esta)\\s+p[aá]gina',
  back: '(?:go\\s+)?back|go\\s+back\\s+a\\s+page|(?:ir\\s+)?atr[aá]s|vuelve\\s+atr[aá]s|volver(?:\\s+atr[aá]s)?|regresar',
  forward: 'go\\s+forward|(?:ir\\s+)?adelante|avanzar',
  reload:
    '(?:reload|refresh)(?:\\s+(?:the|this)\\s+page)?|(?:recarga|recargar|actualiza|actualizar)(?:\\s+(?:la|esta)\\s+p[aá]gina)?',
  new_tab: '(?:open\\s+)?(?:a\\s+)?new\\s+tab|(?:abr[ea]\\s+)?(?:una\\s+)?nueva\\s+pesta[nñ]a',
  undo: 'undo(?:\\s+(?:that|it|this))?|deshac(?:er|e)(?:\\s+eso)?',
};
const SHORTCUT_NAMES = Object.keys(SHORTCUT_PHRASES);
const SHORTCUT = new RegExp(
  '^(?:' + SHORTCUT_NAMES.map((n) => `(${SHORTCUT_PHRASES[n]})`).join('|') + ')$',
  'i',
);

/** Keys that mean something else outside a browser. */
export const BROWSER_ONLY: ReadonlySet<string> = new Set(['find', 'back', 'forward', 'reload', 'new_tab']);
const BROWSER_NAMES = new Set([
  'chrome', 'msedge', 'edge', 'arc', 'orion', 'zen', 'zen browser', 'duckduckgo', 'librewolf', 'tor browser',
  'mullvad browser', 'waterfox', 'floorp', 'vivaldi', 'sigmaos', 'dia', 'comet', 'thorium', 'yandex', 'whale',
  'naver whale', 'epiphany', 'gnome web', 'konqueror',
]);
const BROWSER_FAMILY =
  /^(?:google\s+chrome|chromium|microsoft\s+edge|mozilla\s+firefox|firefox|safari|brave(?:\s+browser)?|opera)(?:\s.*)?$/;

/** True when `app` (a reported or target app name) is a known web browser. */
export function isBrowser(app: string | null | undefined): boolean {
  if (typeof app !== 'string') return false;
  const name = app.trim().toLowerCase().replace(/\.exe$/, '').trim();
  return BROWSER_NAMES.has(name) || BROWSER_FAMILY.test(name);
}

function shortcutKeys(name: string, platform?: string | null): string[] {
  const mac = resolvePlatform(platform) === 'macos';
  if (name === 'back') return mac ? ['cmd', '['] : ['alt', 'left'];
  if (name === 'forward') return mac ? ['cmd', ']'] : ['alt', 'right'];
  const key = ({ find: 'f', reload: 'r', new_tab: 't', undo: 'z' } as Record<string, string>)[name];
  return [mac ? 'cmd' : 'control', key];
}

const REPEAT =
  /^(?:(again|once\s+more|one\s+more\s+time|keep\s+going|keep\s+scrolling|scroll\s+more|more)|((?:a\s+)?(?:little|tiny|bit|wee)(?:\s+bit)?\s+more))$/i;

export class InstantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstantError';
  }
}

export interface Intent {
  kind: 'open' | 'scroll' | 'press' | 'click' | 'type' | 'repeat';
  text: string;
  keys: string[];
  dx: number;
  dy: number;
  button: 'left' | 'right';
  count: number;
  scale: number;
  pages: number;
}

const intent = (kind: Intent['kind'], over: Partial<Intent> = {}): Intent => ({
  kind, text: '', keys: [], dx: 0, dy: 0, button: 'left', count: 1, scale: 1, pages: 0, ...over,
});

function quoted(sIn: string): string | null {
  const s = sIn.trim();
  if (s.length >= 2 && s[0] === s[s.length - 1] && '"\'“'.includes(s[0])) return s.slice(1, -1);
  if (s.length >= 2 && s[0] === '“' && s[s.length - 1] === '”') return s.slice(1, -1);
  return null;
}

export interface MatchOptions {
  lastScroll?: [number, number, number] | null;
  now?: number | null;
  platform?: string | null;
  app?: string | null;
}

const isPrintable = (s: string) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cn}]/u.test(s);

/** The instant command `text` asks for, or null (send it to the model). */
export function match(text: string, opts: MatchOptions = {}): Intent | null {
  const { lastScroll = null, now = null, platform = null, app = null } = opts;
  if (typeof text !== 'string' || text.trim().includes('\n') || text.length > MAX_TYPE_CHARS + 16) return null;
  let request = text.trim().replace(POLITE, '');
  const please = PLEASE_SUFFIX.exec(request);
  if (please) {
    request = request.slice(0, please.index).trimEnd();
    if (request.endsWith(',')) request = request.slice(0, -1);
  }
  const mo = /^open\s+([\s\S]+)$/i.exec(request);
  if (mo) {
    const rest = mo[1];
    const q = quoted(rest);
    if (q !== null || !/\s/.test(rest)) {
      let link = instantLink(q || rest);
      if (q === null && rest.endsWith('.') && !/[/#?]/.test(rest) && (link === null || !link.startsWith('https://'))) {
        const retry = instantLink(rest.slice(0, -1));
        if (retry !== null && retry.startsWith('https://')) link = retry;
      }
      if (link) return intent('open', { text: link });
    }
  }
  const s = request.replace(/’/g, "'").replace(/[ .!]+$/, '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  const vm = /^(\S+)(?:\s+([\s\S]*))?$/.exec(s);
  if (!vm) return null;
  const verb = vm[1].toLowerCase();
  const rest = (vm[2] ?? '').trim();

  if (!/["'“”‘«»]/.test(s)) {
    const norm = low.normalize('NFC').replace(/^[¡¿]+/, '').trim();
    const m = SHORTCUT.exec(norm);
    if (m) {
      const idx = m.slice(1).findIndex((g) => g !== undefined);
      const name = SHORTCUT_NAMES[idx];
      if (BROWSER_ONLY.has(name) && !isBrowser(app)) return null;
      return intent('press', { keys: shortcutKeys(name, platform) });
    }
  }

  if (verb === 'type' && rest) {
    const q = quoted(rest);
    let body: string;
    if (q !== null) body = q;
    else {
      body = rest;
      if (ARTICLE.test(body) || TASKY.test(body)) return null;
    }
    if (!body || [...body].length > MAX_TYPE_CHARS || body.includes('\n') || !isPrintable(body)) return null;
    return intent('type', { text: body });
  }

  if (verb === 'open' && rest) {
    let name = rest.replace(/^(the|my)\s+/i, '').trim();
    name = name.replace(/\s(app|application)$/i, '').trim();
    name = name.replace(/\sfolder$/i, '').trim();
    if (
      !name || name.length > MAX_OPEN_CHARS || name.split(/\s+/).length > 4 || !OPEN_NAME.test(name) ||
      ARTICLE.test(name) || TASKY.test(name) ||
      ['tab', 'window', 'it', 'this', 'that', 'up', 'a new tab', 'new tab'].includes(name.toLowerCase())
    ) return null;
    return intent('open', { text: name });
  }

  let m = SCROLL.exec(low);
  if (m) {
    const sign = m[1] === 'down' ? 1 : -1;
    let notches = DEFAULT_NOTCHES;
    if (m[2]) {
      notches = parseInt(m[2], 10);
      if (!(notches >= 1 && notches <= MAX_NOTCHES)) return null;
    } else if (m[3]) {
      notches = m[3].includes('lot') ? 8 : m[3] === 'more' ? DEFAULT_NOTCHES : 1;
    }
    return intent('scroll', { dy: sign * notches * NOTCH_PX });
  }

  m = PAGE_SCROLL.exec(low);
  if (m) {
    const sign = m[1] === 'down' ? 1 : -1;
    if (m[2]) return intent('scroll', { pages: sign * 0.5 });
    const n = NUM[m[3]] ?? parseInt(m[3], 10);
    if (!(n >= 1 && n <= MAX_PAGES)) return null;
    return intent('scroll', { pages: sign * n });
  }

  m = PAGE_KEY.exec(low);
  if (m) return intent('scroll', { pages: m[1] === 'down' ? 1 : -1 });

  if (ANOTHER_PAGE.test(low)) {
    if (lastScroll && now !== null) {
      const [t, dx, dy] = lastScroll;
      if (now - t >= 0 && now - t <= REPEAT_WINDOW_S && (dx || dy)) return intent('repeat', { dx, dy });
    }
    if (low.startsWith('another') && !low.includes('page') && !low.includes('screen')) return null;
    return intent('scroll', { pages: 1 });
  }

  m = TAB.exec(low);
  if (m) return intent('press', { keys: m[1] === 'next' ? ['control', 'tab'] : ['control', 'shift', 'tab'] });

  m = ZOOM.exec(low);
  if (m) {
    const k = resolvePlatform(platform) === 'macos' ? 'cmd' : 'control';
    return intent('press', { keys: m[1] === 'in' ? [k, '='] : [k, '-'] });
  }

  if (verb === 'press' && rest) {
    let chord = rest.replace(/^(the\s+)/i, '');
    chord = chord.replace(/\s(key|keys)$/i, '').trim();
    const words = chord.replace(/\+/g, ' ').split(/\s+/).filter(Boolean);
    if (!words.length || words.length > 5) return null;
    const keys = parseCombo(words.join('+'));
    if (keys === null) return null;
    return intent('press', { keys });
  }

  m = CLICK.exec(low);
  if (m) {
    if (m[1] === 'double') return intent('click', { count: 2 });
    if (m[1] === 'right') return intent('click', { button: 'right' });
    return intent('click');
  }

  m = REPEAT.exec(low);
  if (m && lastScroll && now !== null) {
    const [t, dx, dy] = lastScroll;
    if (now - t >= 0 && now - t <= REPEAT_WINDOW_S && (dx || dy)) {
      return intent('repeat', { dx, dy, scale: m[2] ? 0.5 : 1 });
    }
  }
  return null;
}

// Python round() is banker's rounding; mirror it.
function pyRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

function scaled(v: number, k: number): number {
  if (!v) return 0;
  return Math.sign(v) * Math.max(40, pyRound(Math.abs(v) * k));
}

/** Command lines for `intent` on a frame of `width` x `height` pixels. */
export function plan(
  it: Intent,
  width: number,
  height: number,
  pointerIn: [number, number] | null = null,
): string[] {
  if (width <= 0 || height <= 0) throw new InstantError('no screen frame yet');
  let pointer = pointerIn;
  if (pointer && !(pointer[0] >= 0 && pointer[0] < width && pointer[1] >= 0 && pointer[1] < height)) pointer = null;
  const [x, y] = pointer ?? [Math.floor(width / 2), Math.floor(height / 2)];
  switch (it.kind) {
    case 'scroll': {
      let dy = it.dy;
      if (it.pages) dy = Math.sign(it.pages) * Math.max(NOTCH_PX, pyRound(Math.abs(it.pages) * height * PAGE_FRACTION));
      return [`scroll ${x} ${y} ${it.dx} ${dy}`];
    }
    case 'repeat':
      return [`scroll ${x} ${y} ${scaled(it.dx, it.scale)} ${scaled(it.dy, it.scale)}`];
    case 'press':
      return ['press ' + it.keys.join('+')];
    case 'type':
      return ['type ' + quote(it.text)];
    case 'open': {
      const error = linkError(it.text);
      if (error) throw new InstantError(error);
      if (it.text.length > MAX_LINK_CHARS) throw new InstantError(`open address exceeds ${MAX_LINK_CHARS} characters`);
      return ['open ' + quote(it.text)];
    }
    case 'click':
      if (!pointer) {
        throw new InstantError(
          'Point at what to click, then hold the talk keys and say “click”: the pointer is not over the screen Freefall sees.',
        );
      }
      if (it.count === 2) return [`double ${x} ${y}`];
      return [`click ${x} ${y}` + (it.button === 'right' ? ' right' : '')];
    default:
      throw new InstantError(`unknown instant command '${(it as Intent).kind}'`);
  }
}

export interface FrameLike {
  width: number;
  height: number;
  meta: Record<string, unknown>;
}

/** Global Quartz point -> pixels of `frame`, or null when outside it. */
export function pointerInFrame(
  gx: number,
  gy: number,
  frame: FrameLike,
  displays: Record<string, { origin: number[]; width_pt: number; height_pt: number }>,
): [number, number] | null {
  if (typeof gx !== 'number' || typeof gy !== 'number' || !Number.isFinite(gx) || !Number.isFinite(gy)) return null;
  const region = frame.meta.region;
  let ox: number, oy: number, wPt: number, hPt: number;
  if (Array.isArray(region) && region.length === 4 && region.every((v) => typeof v === 'number')) {
    [ox, oy, wPt, hPt] = region as number[];
  } else {
    const d = displays[String(frame.meta.display)];
    if (!d) return null;
    try {
      ox = Number(d.origin[0]);
      oy = Number(d.origin[1]);
      wPt = Number(d.width_pt);
      hPt = Number(d.height_pt);
    } catch {
      return null;
    }
    if ([ox, oy, wPt, hPt].some(Number.isNaN)) return null;
  }
  if (!(wPt > 0 && hPt > 0)) return null;
  const lx = gx - ox;
  const ly = gy - oy;
  if (!(lx >= 0 && lx < wPt && ly >= 0 && ly < hPt)) return null;
  return [Math.trunc((lx * frame.width) / wPt), Math.trunc((ly * frame.height) / hPt)];
}
