/**
 * Project hooks, like Cursor's `.cursor/hooks.json`: scripts that run around the IDE's shell commands and
 * file writes. Read from `.architect/hooks.json`, else `.cursor/hooks.json`:
 *   { "version": 1, "hooks": { "beforeShellExecution": [{ "command": "./check.sh" }],
 *                              "afterFileEdit": [{ "command": "npx prettier --write" }] } }
 * The event is sent as JSON on stdin. A before-hook denies by exiting 2 or by printing
 * {"permission":"deny","message":"…"}; any other result allows. After-hooks only observe.
 * A hook that fails to start, or times out (10 s), never blocks anything.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const HOOK_FILES = [".architect/hooks.json", ".cursor/hooks.json"];
export const HOOK_EVENTS = ["beforeShellExecution", "afterShellExecution", "afterFileEdit"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export interface HookDecision { allowed: boolean; message?: string }

const MAX_HOOKS = 10;
const TIMEOUT_MS = 10_000;

/** The hook commands configured for one event (first config file that exists wins). */
export async function loadHooks(root: string, event: HookEvent): Promise<string[]> {
  for (const f of HOOK_FILES) {
    const text = await readFile(path.join(root, f), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    try {
      const list = (JSON.parse(text) as { hooks?: Record<string, unknown> }).hooks?.[event];
      if (!Array.isArray(list)) return [];
      return list
        .map((h) => (h && typeof (h as { command?: unknown }).command === "string" ? (h as { command: string }).command.trim() : ""))
        .filter((c) => c && c.length <= 1000)
        .slice(0, MAX_HOOKS);
    } catch {
      return [];
    }
  }
  return [];
}

function runHook(command: string, cwd: string, payload: unknown): Promise<HookDecision> {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (d: HookDecision) => { if (!done) { done = true; resolve(d); } };
    const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => { child.kill(); finish({ allowed: true }); }, TIMEOUT_MS);
    child.stdout.on("data", (b) => { if (out.length < 10_000) out += String(b); });
    child.on("error", () => { clearTimeout(timer); finish({ allowed: true }); });
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      clearTimeout(timer);
      let msg: string | undefined;
      let deny = code === 2;
      try {
        const j = JSON.parse(out.trim()) as { permission?: string; message?: string };
        if (j.permission === "deny") deny = true;
        if (typeof j.message === "string") msg = j.message.slice(0, 500);
      } catch { /* plain output */ }
      finish(deny ? { allowed: false, message: msg ?? (out.trim().slice(0, 500) || `blocked by hook: ${command}`) } : { allowed: true });
    });
    child.stdin.end(JSON.stringify({ hook_event_name: "", workspace_root: cwd, ...(payload as object) }));
  });
}

/** Run every hook for the event. Stops at the first denial. */
export async function runHooks(root: string, event: HookEvent, payload: Record<string, unknown>): Promise<HookDecision> {
  for (const command of await loadHooks(root, event)) {
    const d = await runHook(command, root, { ...payload, hook_event_name: event });
    if (!d.allowed && event.startsWith("before")) return d;
  }
  return { allowed: true };
}
