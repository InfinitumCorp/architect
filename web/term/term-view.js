// The ARCHITECT terminal view: a full-screen, monospace coding chat in the project folder,
// like Claude Code or Qwen Code. DOM wiring only; the logic lives in the sibling term-*.js modules.
import { parseInput, completeSlash, completeFile, activeMention, InputHistory } from "./term-input.js";
import { formatFooter, nextPermissionMode } from "./term-render.js";
import { dispatchSlash, newSession, upsertSession, findSession, parseSession, titleFrom, trimMessages, MAX_MESSAGES } from "./term-session.js";
import { renderMarkdown, escapeHtml } from "./term-markdown.js";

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
 * onExit() leaves the view; storage and now are injectable for tests.
 */
export function mountTerminal({ root, api, caps = {}, onExit = () => {}, storage = globalThis.localStorage, now = () => Date.now() }) {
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
  const assistantLine = (text) => line("assistant", `<div class="t-md">${renderMarkdown(text)}</div>`);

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

  /** One chat turn. The reply joins the transcript and the session is saved either way. */
  async function ask(messages, { compact = false } = {}) {
    const controller = new AbortController();
    st.running = controller;
    drawFooter();
    const pending = line("pending", `<span class="t-spin">◐</span> thinking…`);
    try {
      const reply = await api("/v1/code/chat", { method: "POST", body: JSON.stringify({ messages, model: st.model || undefined }), signal: controller.signal });
      pending.remove();
      if (compact) {
        st.session.messages = [
          { role: "user", text: `Summary of the earlier conversation:\n${reply.text}` },
          { role: "assistant", text: "Understood. I will continue from that summary." },
        ];
        sys("Conversation compacted: earlier messages are now a summary.");
      } else {
        st.session.messages.push({ role: "assistant", text: reply.text });
        assistantLine(reply.text);
      }
    } catch (err) {
      pending.remove();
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
  return { focus: () => input.focus(), stop: stopRun, state: st };
}
