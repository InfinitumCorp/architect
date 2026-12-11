// The ARCHITECT terminal view: a full-screen, monospace coding chat in the project folder,
// like Claude Code or Qwen Code. DOM wiring only; the logic lives in the sibling term-*.js modules.
import { parseInput, completeSlash, completeFile, activeMention, InputHistory } from "./term-input.js";
import { formatFooter, nextPermissionMode } from "./term-render.js";
import { dispatchSlash, newSession, upsertSession, findSession, parseSession, titleFrom, trimMessages, MAX_MESSAGES } from "./term-session.js";
import { renderMarkdown, escapeHtml } from "./term-markdown.js";
import { eventJson } from "./term-stream.js";
import { splitDiffBlocks, diffSummary } from "./term-diff.js";
import { parseUnifiedDiff } from "./term-render.js";
import { parseTodoMarkdown, formatTodoLines } from "./term-todo.js";

const SESSIONS_KEY = "architect.term.sessions.v1";
const MEMORY_KEY = "architect.term.memory.v1";
const CONTEXT_LIMIT = 200_000;
const HELP = [
  "Commands: /help /clear /model [id] /compact /resume [id] /init /memory [note] /permissions [mode] /exit",
  "Keys: Enter send · ↑/↓ history · Tab complete (/command or @file) · Shift+Tab cycle mode · Esc or Ctrl+C stop",
  "!command runs one shell command in the project folder (this computer only). @path attaches a file to your message.",
].join("\n");
const INIT_PROMPT =
  "Draft an ARCHITECT.md for this project: what it does, its stack, the commands to build, test and run it, and the conventions to follow. Keep it under 80 lines and in Markdown.";

/** Saved sessions from storage. Unreadable entries are dropped. */
export function loadSessions(storage) {
  try {
    const list = JSON.parse(storage.getItem(SESSIONS_KEY) || "[]");
    return (Array.isArray(list) ? list : []).map((s) => parseSession(s)).filter(Boolean);
  } catch {
    return [];
  }
}

function saveSessions(storage, list) {
  try {
    storage.setItem(SESSIONS_KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked: the session works, it is just not kept */
  }
}

function loadNotes(storage) {
  try {
    const n = JSON.parse(storage.getItem(MEMORY_KEY) || "[]");
    return Array.isArray(n) ? n.filter((x) => typeof x === "string").slice(-50) : [];
  } catch {
    return [];
  }
}

/** Rough token estimate for the footer (about four characters per token). */
export const estimateTokens = (messages) => Math.round(messages.reduce((n, m) => n + m.text.length, 0) / 4);

/**
 * Mount the terminal into `root` (the #view-term section). Idempotent per root.
 * deps: api(path, opts) -> parsed JSON (throws on errors); caps ({ shell, defaultModel?, options? });
 * stream(path, { body, signal, onEvent }) runs a server-sent-event request (optional: without it replies arrive whole);
 * onExit() leaves the view; storage and now are injectable for tests.
 */
export function mountTerminal({ root, api, stream = null, caps = {}, onExit = () => {}, storage = globalThis.localStorage, now = () => Date.now() }) {
  if (root.dataset.termMounted) return null;
  root.dataset.termMounted = "1";
  const $ = (id) => root.querySelector(`#${id}`);
  const out = $("term-out");
  const input = $("term-in");
  const pop = $("term-pop");
  const status = $("term-status");
  const history = new InputHistory();
  const st = {
    session: newSession({ id: `s-${now().toString(36)}`, now: now() }),
    model: "",
    running: null,
    items: [],
    index: 0,
  };

  const line = (kind, html) => {
    const div = document.createElement("div");
    div.className = `t-line t-${kind}`;
    div.innerHTML = html;
    out.appendChild(div);
    out.scrollTop = out.scrollHeight;
    return div;
  };
  const sys = (text) => line("sys", `<pre class="t-text">${escapeHtml(text)}</pre>`);
  const error = (text) => line("err", `<pre class="t-text">${escapeHtml(text)}</pre>`);
  const userLine = (text) => line("user", `<div class="t-prompt">›</div><pre class="t-text">${escapeHtml(text)}</pre>`);
  const assistantLine = (text) => renderReply(line("assistant", ""), text);

  /** Fill a reply node: prose as Markdown, each ```diff block as an approve/deny card. */
  function renderReply(node, text) {
    node.innerHTML = "";
    for (const seg of splitDiffBlocks(text)) {
      if (seg.type === "text") {
        const md = document.createElement("div");
        md.className = "t-md";
        md.innerHTML = renderMarkdown(seg.text);
        node.appendChild(md);
      } else node.appendChild(diffCard(seg.diff));
    }
    const plan = planBlock(text);
    if (plan) node.appendChild(plan);
    return node;
  }

  /** A checklist in a reply becomes a plan block: a progress line, then one glyph line per item. */
  function planBlock(text) {
    const items = parseTodoMarkdown(text);
    if (!items.length) return null;
    const block = document.createElement("div");
    block.className = "t-plan";
    block.textContent = formatTodoLines(items).join("\n");
    return block;
  }

  /** A proposed change in the transcript. Approve sends it through /v1/code/patch (strict, checkpointed). */
  function diffCard(diff) {
    const sum = diffSummary(diff);
    const card = document.createElement("div");
    card.className = "t-diff";
    const head = document.createElement("div");
    head.className = "t-diff-head";
    head.textContent = `${sum.files.map((f) => f.path).join(", ") || "Proposed change"} · +${sum.added} −${sum.removed}`;
    const body = document.createElement("pre");
    body.className = "t-diff-body";
    body.innerHTML = parseUnifiedDiff(diff)
      .filter((l) => l.kind !== "meta")
      .map((l) => {
        const sign = l.kind === "add" ? "+" : l.kind === "del" ? "-" : l.kind === "ctx" ? " " : "";
        const cls = l.kind === "file" ? "df-file" : l.kind === "hunk" ? "df-hunk" : `df-${l.kind}`;
        return `<span class="${cls}">${escapeHtml(l.kind === "file" || l.kind === "hunk" ? l.text : sign + l.text)}</span>`;
      })
      .join("\n");
    const actions = document.createElement("div");
    actions.className = "t-diff-actions";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "t-btn primary";
    ok.textContent = "Approve";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "t-btn";
    no.textContent = "Deny";
    const note = document.createElement("span");
    note.className = "t-diff-note";
    const planOnly = st.session.mode === "plan";
    if (planOnly) {
      ok.disabled = true;
      note.textContent = "Plan mode: nothing is written. Shift+Tab switches mode.";
    }
    const settle = (msg) => {
      ok.disabled = true;
      no.disabled = true;
      note.textContent = msg;
    };
    ok.addEventListener("click", async () => {
      ok.disabled = true;
      no.disabled = true;
      note.textContent = "Applying…";
      try {
        const r = await api("/v1/code/patch", { method: "POST", body: JSON.stringify({ diff, label: "Before terminal diff" }) });
        settle(`Applied to ${r.written.map((w) => w.path).join(", ")}. Checkpoint ${r.checkpoint}.`);
      } catch (err) {
        ok.disabled = planOnly;
        no.disabled = false;
        note.textContent = err.message || "The patch did not apply.";
      }
    });
    no.addEventListener("click", () => settle("Denied. Nothing was written."));
    actions.append(ok, no, note);
    card.append(head, body, actions);
    return card;
  }

  function drawFooter() {
    const used = estimateTokens(st.session.messages);
    status.textContent = formatFooter({ model: st.model || caps.defaultModel || "auto", used, limit: CONTEXT_LIMIT, mode: st.session.mode });
    root.dataset.mode = st.session.mode;
    if (st.running) status.textContent += " · working… (Esc to stop)";
  }

  function persist() {
    st.session.updatedAt = now();
    st.session.title = titleFrom(st.session.messages) || st.session.title;
    st.session.messages = trimMessages(st.session.messages, MAX_MESSAGES);
    saveSessions(storage, upsertSession(loadSessions(storage), st.session));
  }

  function replay() {
    out.innerHTML = "";
    for (const m of st.session.messages) (m.role === "user" ? userLine(m.text) : assistantLine(m.text));
    drawFooter();
  }

  /**
   * The reply to a transcript. With a stream, text is handed to onDelta as it arrives and the final
   * reply comes from the "done" event; without one, the whole reply comes back at once.
   */
  async function requestReply(messages, signal, onDelta) {
    const model = st.model || undefined;
    if (!stream) return api("/v1/code/chat", { method: "POST", body: JSON.stringify({ messages, model }), signal });
    let done = null;
    await stream("/v1/code/chat/stream", {
      body: JSON.stringify({ messages, model }),
      signal,
      onEvent: (ev) => {
        const data = eventJson(ev) || {};
        if (ev.event === "delta") onDelta(String(data.text ?? ""));
        else if (ev.event === "done") done = data;
        else if (ev.event === "error") throw new Error(data.message || "The request failed.");
      },
    });
    if (!done || typeof done.text !== "string") throw new Error("The reply ended early.");
    return done;
  }

  /** One chat turn. The reply joins the transcript and the session is saved either way. */
  async function ask(messages, { compact = false } = {}) {
    const controller = new AbortController();
    st.running = controller;
    drawFooter();
    let pending = line("pending", `<span class="t-spin">◐</span> thinking…`);
    let live = null;
    let streamed = "";
    // Text shows as it arrives in one assistant line; the finished reply is rendered once at the end.
    const onDelta = (chunk) => {
      if (compact || !chunk) return;
      streamed += chunk;
      if (pending) pending.remove();
      pending = null;
      if (!live) live = line("assistant", `<div class="t-md"></div>`);
      live.firstChild.innerHTML = renderMarkdown(streamed);
      out.scrollTop = out.scrollHeight;
    };
    try {
      const reply = await requestReply(messages, controller.signal, onDelta);
      if (pending) pending.remove();
      pending = null;
      if (compact) {
        st.session.messages = [
          { role: "user", text: `Summary of the earlier conversation:
${reply.text}` },
          { role: "assistant", text: "Understood. I will continue from that summary." },
        ];
        sys("Conversation compacted: earlier messages are now a summary.");
      } else {
        st.session.messages.push({ role: "assistant", text: reply.text });
        if (live) live.remove();
        assistantLine(reply.text);
      }
    } catch (err) {
      if (pending) pending.remove();
      if (err.name === "AbortError") sys("Stopped.");
      else error(err.message || "The request failed.");
    } finally {
      st.running = null;
      persist();
      drawFooter();
    }
  }

  async function sendText(text) {
    st.session.messages.push({ role: "user", text });
    userLine(text);
    const notes = loadNotes(storage);
    const messages = st.session.messages.map((m) => ({ ...m }));
    if (notes.length && messages[0]) messages[0] = { ...messages[0], text: `Notes for this project:\n${notes.map((n) => `- ${n}`).join("\n")}\n\n${messages[0].text}` };
    await ask(messages);
  }

  async function runShell(command) {
    if (!caps.shell) return sys("Shell commands run only on this computer.");
    const controller = new AbortController();
    st.running = controller;
    drawFooter();
    const node = line("shell", `<div class="t-cmd">$ ${escapeHtml(command)}</div><pre class="t-out">running…</pre>`);
    try {
      const r = await api("/v1/shell", { method: "POST", body: JSON.stringify({ command }), signal: controller.signal });
      node.querySelector(".t-out").textContent = r.output || "(no output)";
      node.insertAdjacentHTML("beforeend", `<div class="t-code">exit ${r.code}${r.timedOut ? " · timed out" : ""} · ${(r.ms / 1000).toFixed(1)}s</div>`);
    } catch (err) {
      node.querySelector(".t-out").textContent = err.name === "AbortError" ? "Stopped." : err.message;
    } finally {
      st.running = null;
      drawFooter();
    }
  }


  // ── Slash commands ──
  async function runSlash(parsed) {
    const a = dispatchSlash(parsed);
    switch (a.action) {
      case "error":
        return error(a.message);
      case "help":
        return sys(HELP);
      case "clear":
        st.session.messages = [];
        out.innerHTML = "";
        persist();
        return sys("Transcript cleared.");
      case "model-list":
        return sys(["Models:", ...(caps.options || []).map((o) => `  ${o.id}  ${o.label ?? ""}`), `Current: ${st.model || caps.defaultModel || "auto"}`].join("\n"));
      case "model":
        st.model = a.model;
        drawFooter();
        return sys(`Model set to ${a.model}.`);
      case "permissions-show":
        return sys(`Permission mode: ${st.session.mode}. Shift+Tab cycles default → auto-edit → plan → yolo.`);
      case "permissions-set":
        st.session.mode = a.mode;
        persist();
        drawFooter();
        return sys(`Permission mode set to ${a.mode}.`);
      case "memory-show": {
        const notes = loadNotes(storage);
        return sys(notes.length ? notes.map((n, i) => `${i + 1}. ${n}`).join("\n") : "No notes yet. Add one with /memory <note>.");
      }
      case "memory-add": {
        const notes = [...loadNotes(storage), a.note].slice(-50);
        storage.setItem(MEMORY_KEY, JSON.stringify(notes));
        return sys("Noted. It is sent with your next message.");
      }
      case "compact":
        if (!st.session.messages.length) return sys("Nothing to compact yet.");
        return ask([...st.session.messages, { role: "user", text: "Summarize this conversation in under 200 words so we can continue from it." }], { compact: true });
      case "init":
        sys("Drafting ARCHITECT.md. The reply is text: save it as ARCHITECT.md in the project folder.");
        return sendText(INIT_PROMPT);
      case "resume": {
        const list = loadSessions(storage);
        if (!a.session) return sys(list.length ? list.slice(0, 10).map((s) => `${s.id.slice(0, 12)}  ${s.title || "(untitled)"}`).join("\n") : "No saved sessions.");
        const found = findSession(list, a.session);
        if (!found) return error(`No saved session matches "${a.session}".`);
        st.session = found;
        replay();
        return sys(`Resumed: ${found.title || found.id}`);
      }
      case "exit":
        return onExit();
      default:
        return error("Unknown command.");
    }
  }

  // ── Submit, completion popup, keys ──
  async function submit(raw) {
    const parsed = parseInput(raw);
    if (parsed.kind === "empty") return;
    history.push(raw);
    input.value = "";
    hidePop();
    if (st.running) return sys("Still working on the last request. Esc stops it.");
    if (parsed.kind === "slash") return runSlash(parsed);
    if (parsed.kind === "shell") return runShell(parsed.command);
    return sendText(parsed.text);
  }

  function showPop(items, kind) {
    st.items = items;
    st.index = 0;
    st.kind = kind;
    pop.innerHTML = items.map((it, i) => `<button type="button" class="t-opt${i === 0 ? " on" : ""}" data-i="${i}">${escapeHtml(it.label)}${it.hint ? `<span>${escapeHtml(it.hint)}</span>` : ""}</button>`).join("");
    pop.hidden = !items.length;
  }
  function hidePop() {
    pop.hidden = true;
    st.items = [];
  }
  function moveHighlight(step) {
    if (!st.items.length) return;
    st.index = (st.index + step + st.items.length) % st.items.length;
    [...pop.children].forEach((b, i) => b.classList.toggle("on", i === st.index));
  }
  function applyItem(it) {
    if (st.kind === "slash") input.value = `/${it.name}${it.args ? " " : ""}`;
    else {
      const m = /(?:^|\s)@([^\s@]*)$/.exec(input.value);
      input.value = input.value.slice(0, input.value.length - (m ? m[1].length : 0)) + it.value + " ";
    }
    hidePop();
    input.focus();
  }
  async function complete() {
    const v = input.value;
    if (v.startsWith("/") && !v.includes(" ")) {
      const items = completeSlash(v).map((c) => ({ name: c.name, args: c.args, label: `/${c.name}${c.args ? ` ${c.args}` : ""}`, hint: c.hint }));
      st.kind = "slash";
      if (items.length === 1) applyItem(items[0]);
      else showPop(items, "slash");
      return;
    }
    const q = activeMention(v);
    if (q === null) return;
    try {
      const { files } = await api(`/v1/files?q=${encodeURIComponent(q)}`);
      const list = completeFile(q, files || []);
      st.kind = "file";
      if (list.length === 1) applyItem({ value: list[0] });
      else if (list.length) showPop(list.map((f) => ({ label: f, value: f })), "file");
      else hidePop();
    } catch (err) {
      error(err.message);
    }
  }
  function stopRun() {
    if (st.running) st.running.abort();
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!pop.hidden && st.items.length) return applyItem(st.items[st.index]);
      return submit(input.value);
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!pop.hidden) return moveHighlight(-1);
      input.value = history.up(input.value);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!pop.hidden) return moveHighlight(1);
      input.value = history.down();
    } else if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      st.session.mode = nextPermissionMode(st.session.mode);
      persist();
      drawFooter();
    } else if (e.key === "Tab") {
      e.preventDefault();
      complete();
    } else if (e.key === "Escape") {
      if (st.running) stopRun();
      else hidePop();
    } else if (e.key === "c" && e.ctrlKey) {
      if (st.running) stopRun();
      else if (input.value) input.value = "";
      else sys("Type /exit to leave the terminal.");
    } else if (e.key === "l" && e.ctrlKey) {
      e.preventDefault();
      out.innerHTML = "";
    }
  });
  input.addEventListener("input", () => {
    const v = input.value;
    if (v.startsWith("/") && !v.includes(" ")) showPop(completeSlash(v).map((c) => ({ name: c.name, args: c.args, label: `/${c.name}${c.args ? ` ${c.args}` : ""}`, hint: c.hint })), "slash");
    else if (!pop.hidden && st.kind === "slash") hidePop();
  });
  pop.addEventListener("mousedown", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    e.preventDefault();
    const it = st.items[Number(b.dataset.i)];
    if (it) applyItem(it);
  });
  root.addEventListener("click", (e) => {
    if (e.target === root.querySelector("#term-out")) input.focus();
  });

  sys("ARCHITECT terminal. Type a request, /help for commands, or !command for a shell command in the project folder.");
  drawFooter();
  return { focus: () => input.focus(), stop: stopRun, state: st, setModel: (id) => { st.model = id; drawFooter(); sys(`Model set to ${id}.`); } };
}
