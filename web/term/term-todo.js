// Pure todo / plan list for the ARCHITECT terminal view: parse a markdown checklist or a list of
// { text, status } items, summarise progress, and draw the footer lines. No DOM access.

export const TODO_STATUSES = ["pending", "doing", "done"];
export const TODO_GLYPH = { pending: "☐", doing: "◐", done: "☑" };
export const MAX_TODOS = 50;

/** Map loose status words onto pending / doing / done. Unknown words are pending. */
export function normaliseTodoStatus(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "x" || s === "done" || s === "completed" || s === "complete" || s === "true") return "done";
  if (s === "~" || s === "doing" || s === "in_progress" || s === "in progress" || s === "active" || s === "running") return "doing";
  return "pending";
}

/** Clean one item: text trimmed to one line and 200 characters, status normalised. */
export function normaliseTodo(item) {
  const text = String(item?.text ?? item?.content ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!text) return null;
  return { text, status: normaliseTodoStatus(item?.status) };
}

/** Parse "- [ ] a", "- [x] b", "* [~] c" lines (also numbered lists). Other lines are ignored. */
export function parseTodoMarkdown(markdown) {
  const out = [];
  for (const line of String(markdown ?? "").split(/\r?\n/)) {
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX~])\]\s+(.*)$/.exec(line);
    if (!m) continue;
    const item = normaliseTodo({ text: m[2], status: m[1] === " " ? "pending" : m[1] });
    if (item) out.push(item);
    if (out.length >= MAX_TODOS) break;
  }
  return out;
}

/** Accept an array of items (or a JSON string of one) and return cleaned items, capped. */
export function todoList(input) {
  let list = input;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return parseTodoMarkdown(list);
    }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const item = normaliseTodo(raw);
    if (item) out.push(item);
    if (out.length >= MAX_TODOS) break;
  }
  return out;
}

/** Counts and a whole-number percentage: { total, done, doing, pending, percent }. */
export function todoProgress(list) {
  const items = Array.isArray(list) ? list : [];
  const total = items.length;
  const done = items.filter((t) => t.status === "done").length;
  const doing = items.filter((t) => t.status === "doing").length;
  const pending = total - done - doing;
  const percent = total ? Math.round((done / total) * 100) : 0;
  return { total, done, doing, pending, percent };
}

/** Footer lines: a summary, then one glyph line per item. Empty list gives no lines. */
export function formatTodoLines(list) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) return [];
  const p = todoProgress(items);
  const head = `Plan ${p.done}/${p.total} done (${p.percent}%)`;
  return [head, ...items.map((t) => `  ${TODO_GLYPH[t.status] ?? TODO_GLYPH.pending} ${t.text}`)];
}
