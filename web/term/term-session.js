// Pure session logic for the ARCHITECT terminal view: slash-command dispatch and session save/resume.
import { PERMISSION_MODES, isPermissionMode } from "./term-render.js";

export const SESSION_VERSION = 1;
export const MAX_SESSIONS = 20;
export const MAX_MESSAGES = 400;

/**
 * Turn a parsed slash command into what the view should do. Unknown commands and bad arguments
 * come back as { action: "error", message } so the view can print them in the transcript.
 */
export function dispatchSlash(parsed) {
  const name = parsed?.name;
  const args = String(parsed?.args ?? "").trim();
  if (!parsed?.known) return { action: "error", message: `Unknown command /${name ?? ""}. Type /help.` };
  switch (name) {
    case "help":
      return { action: "help" };
    case "clear":
      return { action: "clear" };
    case "compact":
      return { action: "compact" };
    case "init":
      return { action: "init" };
    case "exit":
      return { action: "exit" };
    case "model":
      return args ? { action: "model", model: args } : { action: "model-list" };
    case "resume":
      return { action: "resume", session: args || null };
    case "memory":
      return args ? { action: "memory-add", note: args } : { action: "memory-show" };
    case "permissions":
      if (!args) return { action: "permissions-show" };
      if (!isPermissionMode(args)) return { action: "error", message: `Mode must be one of: ${PERMISSION_MODES.join(", ")}.` };
      return { action: "permissions-set", mode: args };
    default:
      return { action: "error", message: `Unknown command /${name}. Type /help.` };
  }
}

/** A new empty session record. */
export function newSession({ id, model = "", mode = "default", now = Date.now() } = {}) {
  return { v: SESSION_VERSION, id: id ?? `s-${now.toString(36)}`, title: "", createdAt: now, updatedAt: now, model, mode, messages: [] };
}

/** Keep the newest messages only, so a long session stays small in storage. */
export function trimMessages(messages, max = MAX_MESSAGES) {
  const list = Array.isArray(messages) ? messages : [];
  return list.length > max ? list.slice(list.length - max) : list;
}

/** Title from the first user message: first 60 characters of its first line. */
export function titleFrom(messages) {
  const first = (Array.isArray(messages) ? messages : []).find((m) => m && m.role === "user" && typeof m.text === "string");
  if (!first) return "";
  return first.text.split("\n")[0].trim().slice(0, 60);
}

/** Validate and normalise a stored session. Returns null when it is not a session this version can read. */
export function parseSession(raw) {
  let s = raw;
  if (typeof raw === "string") {
    try {
      s = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!s || typeof s !== "object" || s.v !== SESSION_VERSION || typeof s.id !== "string") return null;
  const messages = Array.isArray(s.messages)
    ? s.messages.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
    : [];
  return {
    v: SESSION_VERSION,
    id: s.id,
    title: typeof s.title === "string" && s.title ? s.title : titleFrom(messages),
    createdAt: Number(s.createdAt) || 0,
    updatedAt: Number(s.updatedAt) || 0,
    model: typeof s.model === "string" ? s.model : "",
    mode: isPermissionMode(s.mode) ? s.mode : "default",
    messages: trimMessages(messages),
  };
}

/** Saved sessions, newest first, capped at MAX_SESSIONS. Input and output are arrays of session records. */
export function upsertSession(list, session) {
  const others = (Array.isArray(list) ? list : []).filter((s) => s && s.id !== session.id);
  return [session, ...others].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SESSIONS);
}

/** Find one saved session by id, by a unique id prefix, or (when `ref` is empty) the newest. */
export function findSession(list, ref) {
  const all = Array.isArray(list) ? list : [];
  if (!ref) return all[0] ?? null;
  const exact = all.find((s) => s.id === ref);
  if (exact) return exact;
  const matches = all.filter((s) => s.id.startsWith(ref));
  return matches.length === 1 ? matches[0] : null;
}
