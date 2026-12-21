/**
 * Offline heuristic decider. No network, instant, deliberately conservative.
 * Used as the fallback when no decider key is configured and inside the safety
 * gate when a remote decider times out.
 * Ported from walidboulanouar/freefall src/freefall/decide/local.py (MIT).
 *
 * The risk word lists live in ../risk.ts (single source of truth for the
 * English and international lists); this module adds the text readings
 * (normalisation, combining-mark stripping, Cyrillic/Greek lookalikes),
 * the imperative reader, risk levels, the choice scorer and the LocalDecider.
 */
import { BACKS_OUT, normalize, risky } from '../risk.js';
import { Answer, DecideOptions, Decider, Question } from './base.js';

export { BACKS_OUT };

const IMPERATIVE = new RegExp(
  '\\b(open|search|click|go to|find|show|type|scroll|close|play|send|write|move|start|stop|' +
    'can you|could you|please|help me|let\'?s|freefall)\\b',
  'i',
);

const IMPERATIVE_LATIN = [
  // es
  'abre|abrir|busca|buscar|haz clic|pulsa|escribe|muestra|cierra|encuentra|por favor',
  // fr
  "ouvre|ouvrir|cherche|écris|montre|va sur|ferme|trouve|s'il te plaît|s'il vous plaît",
  // de
  'öffne|öffnen|suche|klick|klicke|tippe|schreib|schreibe|zeig|zeige|geh zu|schließe|finde|bitte',
  // pt
  'abra|pesquise|busque|digite|escreva|mostre|vá para|feche|encontre',
  // ru
  'открой|найди|нажми|напиши|введи|покажи|перейди|закрой|пожалуйста',
].join('|');
const IMPERATIVE_I18N = new RegExp(`(?<![\\p{L}\\p{N}_])(${IMPERATIVE_LATIN})(?![\\p{L}\\p{N}_])`, 'iu');
const IMPERATIVE_PLAIN = new RegExp(
  [
    'افتح|ابحث|اضغط|انقر|اكتب|اعرض|اذهب|أغلق|من فضلك',
    'खोलो|खोलें|खोजो|खोजें|क्लिक|लिखो|लिखें|दिखाओ|दिखाएं|कृपया',
    '打开|搜索|查找|点击|输入|显示|关闭',
    '開いて|検索|探して|クリック|入力|表示|閉じて|ください',
    '열어|검색|찾아|클릭|입력|보여|닫아|주세요',
  ].join('|'),
  'u',
);

const MILD = /\b(save|download|install|accept|allow|share|invite|reply|forward|close|quit)\b/i;

/** Invisible format marks an app or page can put inside a word. */
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;

/** Cyrillic and Greek letters drawn like Latin ones ("Ѕеnd" reads as Send). */
const LOOKALIKES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', з: '3', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p',
  с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ϲ: 'c', ϳ: 'j',
};

/** Compatibility-folded, invisible-free, case-folded text. */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '').toLowerCase();
}

/** Text without combining marks (casefolded Turkish İ: i + combining dot). */
export function stripMarks(text: string): string {
  return text.normalize('NFD').replace(/\p{Mn}/gu, '').normalize('NFC');
}

/** Accented words that say something safe but read risky once marks are stripped. */
const MARKED_SAFE = /\bpagó\b/gu;

function lookalike(s: string): string {
  let out = '';
  for (const ch of s) out += LOOKALIKES[ch] ?? ch;
  return out;
}

/**
 * The text the four ways `risky` reads it: normalized, without combining
 * marks, and both with Cyrillic and Greek lookalike letters taken as Latin.
 */
export function readings(text: string): string[] {
  const n = normalizeText(text);
  const s = stripMarks(n);
  return [n, s, lookalike(n), lookalike(s)];
}

/**
 * True when `text` names an irreversible, high-risk action. An underscore is
 * read as a space so `send_button` is found at a word boundary.
 */
export function riskyText(text: string): boolean {
  const n = normalizeText(text).replace(/_/g, ' ');
  for (const t of [n, stripMarks(n.replace(MARKED_SAFE, ' '))]) {
    if (risky(t) || risky(lookalike(t))) return true;
  }
  return false;
}

export function imperative(text: string): boolean {
  return IMPERATIVE.test(text) || IMPERATIVE_I18N.test(text) || IMPERATIVE_PLAIN.test(text);
}

/** 0 .. levels-1. */
export function riskLevel(text: string, levels = 5): number {
  const top = levels - 1;
  if (riskyText(text)) return top;
  if (MILD.test(text)) return Math.max(1, Math.floor(top / 2));
  return 0;
}

/** Word-set similarity scores for choice options; softmax-free normalisation. */
export function choiceScores(text: string, options: readonly string[]): Record<string, number> {
  const words = new Set((normalize(text).match(/[\p{L}\p{N}_]+/gu) ?? []));
  const scores = options.map((o) => {
    const ow = new Set((normalize(o).match(/[\p{L}\p{N}_]+/gu) ?? []));
    let hits = 0;
    for (const w of ow) if (words.has(w)) hits++;
    return hits + 0.01;
  });
  const total = scores.reduce((a, b) => a + b, 0) || 1;
  const out: Record<string, number> = {};
  options.forEach((o, i) => (out[o] = scores[i] / total));
  return out;
}

export class LocalDecider implements Decider {
  readonly name = 'local';

  async decide(questions: Question[], opts: DecideOptions = {}): Promise<Answer[]> {
    const start = performance.now();
    const text = opts.text ?? '';
    const out: Answer[] = [];
    for (const q of questions) {
      const a: Answer = { name: q.name, kind: q.kind, backend: this.name, latencyMs: 0 };
      if (q.kind === 'predicate') {
        if (q.name === 'addressed_to_agent') a.probability = imperative(text) ? 0.85 : 0.3;
        else if (q.name === 'needs_replan') a.probability = 0.1;
        else a.probability = 0.5;
      } else if (q.kind === 'choice') {
        const opts2 = q.options ?? [];
        a.probabilities = choiceScores(text, opts2);
        if (opts2.length) {
          let best = opts2[0];
          for (const o of opts2) if (a.probabilities[o] > a.probabilities[best]) best = o;
          a.choice = best;
        } else a.choice = null;
      } else {
        a.score = riskLevel(text, q.levels ?? 5);
      }
      a.latencyMs = performance.now() - start;
      out.push(a);
    }
    return out;
  }
}

export function create(_specRest?: string, _config?: unknown): LocalDecider {
  return new LocalDecider();
}

// normalize() from risk.ts is exported for callers that only need folding.
export { normalize };
