// Pure Markdown-lite rendering for the terminal transcript: paragraphs, lists, inline code,
// headings, and fenced code with syntax colours. Every string is HTML-escaped; no DOM access.

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "do", "switch", "case", "break", "continue",
  "class", "extends", "new", "import", "from", "export", "default", "async", "await", "try", "catch", "finally", "throw",
  "true", "false", "null", "undefined", "def", "elif", "None", "True", "False", "in", "is", "not", "and", "or", "fn",
  "pub", "struct", "impl", "let", "mut", "use", "package", "interface", "type", "enum", "yield", "with", "as",
]);

const TOKEN_RE = /(\/\/.*$|#.*$|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

/** One line of code as HTML with tk-* spans (comment, string, num, kw). */
export function highlightLine(line) {
  const src = String(line ?? "");
  let out = "";
  let last = 0;
  for (const m of src.matchAll(TOKEN_RE)) {
    const tok = m[0];
    const at = m.index ?? 0;
    out += escapeHtml(src.slice(last, at));
    let cls = "";
    if (tok.startsWith("//") || tok.startsWith("#")) cls = "tk-c";
    else if (/^["'`]/.test(tok)) cls = "tk-s";
    else if (/^\d/.test(tok)) cls = "tk-n";
    else if (KEYWORDS.has(tok)) cls = "tk-k";
    out += cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
    last = at + tok.length;
  }
  return out + escapeHtml(src.slice(last));
}

function inline(s) {
  // `code` first, so emphasis is not applied inside it; then **bold**.
  const parts = String(s).split(/(`[^`\n]+`)/g);
  return parts
    .map((p, i) => (i % 2 === 1 ? `<code>${escapeHtml(p.slice(1, -1))}</code>` : escapeHtml(p).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")))
    .join("");
}

/** Render a reply (Markdown-lite) to safe HTML. */
export function renderMarkdown(text) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) html.push(`<p>${para.map(inline).join("<br>")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) html.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flushPara();
      flushList();
      const lang = fence[1].toLowerCase();
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      const code = body.map((l) => (lang === "diff" ? escapeHtml(l) : highlightLine(l))).join("\n");
      html.push(`<pre class="tk-block" data-lang="${escapeHtml(lang || "text")}">${code}</pre>`);
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      html.push(`<h${heading[1].length + 2}>${inline(heading[2])}</h${heading[1].length + 2}>`);
      continue;
    }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) {
      flushPara();
      (list ??= []).push(item[1]);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return html.join("\n");
}
