// Pure rendering helpers for the ARCHITECT terminal view: diffs, tool-call glyphs,
// the status footer, permission modes, and small code highlighting. No DOM access.

export const PERMISSION_MODES = ["default", "auto-edit", "plan", "yolo"];

/** Shift+Tab cycles default → auto-edit → plan → yolo → default. */
export function nextPermissionMode(mode) {
  const i = PERMISSION_MODES.indexOf(mode);
  return PERMISSION_MODES[(i + 1) % PERMISSION_MODES.length] ?? "default";
}

export function isPermissionMode(mode) {
  return PERMISSION_MODES.includes(mode);
}

/** Glyph and label for a tool call's status. */
export const TOOL_STATUS = {
  pending: { glyph: "○", label: "queued" },
  running: { glyph: "◐", label: "running" },
  ok: { glyph: "✓", label: "done" },
  error: { glyph: "✗", label: "failed" },
  denied: { glyph: "⊘", label: "denied" },
};

export function toolStatus(status) {
  return TOOL_STATUS[status] ?? TOOL_STATUS.pending;
}

/** Tool kinds the transcript groups as read / edit / run / search. */
export function toolKind(name) {
  const n = String(name ?? "").toLowerCase();
  if (/(edit|write|patch|create|replace)/.test(n)) return "edit";
  if (/(run|shell|bash|exec|command)/.test(n)) return "run";
  if (/(search|grep|find|glob|lookup)/.test(n)) return "search";
  return "read";
}

/** Short one-line summary of a tool call for the transcript header. */
export function toolHeadline(name, input) {
  const kind = toolKind(name);
  const i = input && typeof input === "object" ? input : {};
  const target = i.path ?? i.file ?? i.command ?? i.query ?? i.pattern ?? "";
  return `${kind === "run" ? "Run" : kind === "edit" ? "Edit" : kind === "search" ? "Search" : "Read"}(${String(target).slice(0, 160)})`;
}

/**
 * Parse a unified diff into typed lines: file | hunk | add | del | ctx | meta.
 * Each add/del/ctx line carries its old/new line numbers when known.
 */
export function parseUnifiedDiff(text) {
  const out = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("+++ ")) {
      out.push({ kind: "file", text: line.slice(4).replace(/^b\//, "") });
    } else if (line.startsWith("--- ") || line.startsWith("diff ") || line.startsWith("index ")) {
      out.push({ kind: "meta", text: line });
    } else if (line.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      oldNo = m ? Number(m[1]) : 0;
      newNo = m ? Number(m[2]) : 0;
      out.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), newNo: newNo++ });
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldNo: oldNo++ });
    } else if (line.startsWith(" ")) {
      out.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    } else if (line.startsWith("\\")) {
      out.push({ kind: "meta", text: line });
    }
  }
  return out;
}

/** Counts for a diff summary line such as "+3 −1". */
export function diffStats(lines) {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === "add") added += 1;
    else if (l.kind === "del") removed += 1;
  }
  return { added, removed };
}

/** 1234 → "1.2k", 1234567 → "1.2M". */
export function fmtTokens(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

/** Share of the context window in use, 0–100. */
export function contextPercent(used, limit) {
  const l = Number(limit) || 0;
  if (l <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round(((Number(used) || 0) / l) * 100)));
}

/** The status footer: model · folder (branch) · context · permission mode. */
export function formatFooter({ model, cwd, branch, used = 0, limit = 0, mode = "default" } = {}) {
  const parts = [];
  parts.push(model || "no model");
  if (cwd) parts.push(cwd);
  if (branch) parts.push(`(${branch})`);
  if (limit > 0) parts.push(`ctx ${contextPercent(used, limit)}% · ${fmtTokens(used)}/${fmtTokens(limit)}`);
  else if (used > 0) parts.push(`${fmtTokens(used)} tokens`);
  parts.push(`mode: ${mode}`);
  return parts.join(" · ");
}
