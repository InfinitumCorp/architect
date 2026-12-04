// Inline diff blocks in a terminal reply: a fenced ```diff (or ```patch) block becomes an approve/deny card.
// Pure logic only: no DOM. The view draws the cards and calls /v1/code/patch when the person approves.
import { parseUnifiedDiff, diffStats } from "./term-render.js";

const OPEN_RE = /^```(diff|patch)\s*$/;

/**
 * Split a reply into text and diff segments, in order. An unclosed fence is treated as text, so a
 * half-streamed diff never shows an approve button.
 */
export function splitDiffBlocks(text) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const segs = [];
  let prose = [];
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN_RE.test(lines[i])) {
      prose.push(lines[i]);
      continue;
    }
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === "```") {
        end = j;
        break;
      }
    }
    if (end < 0) {
      prose.push(lines[i]);
      continue;
    }
    if (prose.length) segs.push({ type: "text", text: prose.join("\n") });
    prose = [];
    segs.push({ type: "diff", diff: lines.slice(i + 1, end).join("\n") });
    i = end;
  }
  if (prose.length) segs.push({ type: "text", text: prose.join("\n") });
  return segs;
}

/** Files a diff changes, with +/- counts, for the card header. */
export function diffSummary(diff) {
  const parsed = parseUnifiedDiff(diff);
  const files = [];
  let cur = null;
  for (const l of parsed) {
    if (l.kind === "file") {
      cur = { path: l.text, lines: [] };
      files.push(cur);
    } else if (cur && (l.kind === "add" || l.kind === "del" || l.kind === "ctx")) cur.lines.push(l);
  }
  const total = diffStats(parsed);
  return { files: files.map((f) => ({ path: f.path, ...diffStats(f.lines) })), added: total.added, removed: total.removed };
}
