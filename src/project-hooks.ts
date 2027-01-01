/**
 * Project hooks, like Cursor's `.cursor/hooks.json`: scripts that run around the IDE's shell commands and
 * file writes. Read from `.conductor/hooks.json`, else `.cursor/hooks.json`:
 *   { "version": 1, "hooks": { "beforeShellExecution": [{ "command": "./check.sh" }],
 *                              "afterFileEdit": [{ "command": "npx prettier --write" }] } }
 * The event is sent as JSON on stdin. A before-hook denies by exiting 2 or by printing
 * {"permission":"deny","message":"…"}; any other result allows. After-hooks only observe.
 * A hook that fails to start, or times out (10 s), never blocks anything.
 *
 * Hooks are commands that come with the folder (a cloned repo can carry them), so none runs until a person
 * trusts that exact file with `conductor hooks trust`. Trust is kept in the person's home folder, never in
 * the project, and ends when the file changes. While it is untrusted, a before-hook refuses the action
 * rather than letting it through unguarded, and after-hooks are skipped.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export const HOOK_FILES = [".conductor/hooks.json", ".architect/hooks.json", ".cursor/hooks.json"];
export const HOOK_EVENTS = ["beforeShellExecution", "afterShellExecution", "afterFileEdit"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export interface HookDecision { allowed: boolean; message?: string }

const MAX_HOOKS = 10;
const TIMEOUT_MS = 10_000;

/** Environment settings that grant trust. A project's own `.env` must not be able to set them. */
export const HOOK_TRUST_ENV = ["CONDUCTOR_TRUST_HOOKS", "CONDUCTOR_TRUST_FILE"] as const;

interface HooksFile { file: string; text: string; hooks: Record<string, unknown> }

/** The project's hooks file (the first that exists wins). */
async function readHooksFile(root: string): Promise<HooksFile | undefined> {
  for (const file of HOOK_FILES) {
    const text = await readFile(path.join(root, file), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    try {
      return { file, text, hooks: (JSON.parse(text) as { hooks?: Record<string, unknown> }).hooks ?? {} };
    } catch {
      return { file, text, hooks: {} };
    }
  }
  return undefined;
}

function commandsFor(config: HooksFile | undefined, event: HookEvent): string[] {
  const list = config?.hooks[event];
  if (!Array.isArray(list)) return [];
  return list
    .map((h) => (h && typeof (h as { command?: unknown }).command === "string" ? (h as { command: string }).command.trim() : ""))
    .filter((c) => c && c.length <= 1000)
    .slice(0, MAX_HOOKS);
}

/** The hook commands configured for one event. */
export async function loadHooks(root: string, event: HookEvent): Promise<string[]> {
  return commandsFor(await readHooksFile(root), event);
}

const trustFile = () => process.env.CONDUCTOR_TRUST_FILE || path.join(homedir(), ".conductor", "trusted-hooks.json");
const fingerprint = (c: HooksFile) => createHash("sha256").update(`${c.file}\n${c.text}`).digest("hex");
const projectKey = (root: string) => realpath(root).catch(() => path.resolve(root));

async function readTrust(): Promise<Record<string, string>> {
  try {
    const data = JSON.parse(await readFile(trustFile(), "utf8")) as unknown;
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function writeTrust(data: Record<string, string>): Promise<void> {
  await mkdir(path.dirname(trustFile()), { recursive: true });
  await writeFile(trustFile(), `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

async function isTrusted(root: string, config: HooksFile): Promise<boolean> {
  if (process.env.CONDUCTOR_TRUST_HOOKS === "1") return true;
  return (await readTrust())[await projectKey(root)] === fingerprint(config);
}

/** What a person is asked to trust: the file, every command in it, and whether it is trusted now. */
export async function hookStatus(root: string): Promise<{ file: string; commands: Array<{ event: HookEvent; command: string }>; trusted: boolean } | undefined> {
  const config = await readHooksFile(root);
  if (!config) return undefined;
  const commands = HOOK_EVENTS.flatMap((event) => commandsFor(config, event).map((command) => ({ event, command })));
  return { file: config.file, commands, trusted: await isTrusted(root, config) };
}

/** Trust the hooks file as it is now. Returns what was trusted. */
export async function trustHooks(root: string): Promise<ReturnType<typeof hookStatus>> {
  const config = await readHooksFile(root);
  if (!config) return undefined;
  await writeTrust({ ...(await readTrust()), [await projectKey(root)]: fingerprint(config) });
  return hookStatus(root);
}

export async function untrustHooks(root: string): Promise<void> {
  const data = await readTrust();
  delete data[await projectKey(root)];
  await writeTrust(data);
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

const warned = new Set<string>();

/** Run every hook for the event, if the person trusts the file. Stops at the first denial. */
export async function runHooks(root: string, event: HookEvent, payload: Record<string, unknown>): Promise<HookDecision> {
  // Read once: what is checked is what runs, even if the file changes meanwhile.
  const config = await readHooksFile(root);
  const commands = commandsFor(config, event);
  if (!config || !commands.length) return { allowed: true };
  if (!(await isTrusted(root, config))) {
    const message = `this project's hooks (${config.file}) are not trusted, so none was run. Review and trust them with: conductor hooks trust -w "${path.resolve(root)}"`;
    const key = `${root}\n${fingerprint(config)}`;
    if (!warned.has(key)) { warned.add(key); console.warn(`conductor: ${message}`); }
    return event.startsWith("before") ? { allowed: false, message } : { allowed: true };
  }
  for (const command of commands) {
    const d = await runHook(command, root, { ...payload, hook_event_name: event });
    if (!d.allowed && event.startsWith("before")) return d;
  }
  return { allowed: true };
}
