/**
 * User rules — Cursor's "User Rules" and Grok's "Customize Grok" custom instructions: one piece of
 * standing guidance a person writes once ("answer in British English", "prefer pnpm", "keep replies
 * short") that Architect follows in every agent run, routine, inline edit and composer change for them.
 *
 * Project rules (AGENTS.md, .cursor/rules…) belong to a repository; user rules belong to the person and
 * follow them across projects. They are keyed to the Cumulus://ID owner ("local" when signed out),
 * stored as a local JSON silo under the data directory like memory and connections, and can be read,
 * replaced and cleared at /v1/user-rules. They are instructions, never secrets: text that looks like a
 * key or password is refused.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { capPerOwner } from "./fs-safe.js";

export const USER_RULES_MAX = 4_000;
const MAX_OWNERS = 10_000;
/** Something that looks like a credential, not guidance. */
const SECRETISH = /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*\S{6,}/i;

export interface UserRules {
  owner: string;
  text: string;
  updatedAt: string;
}

export class UserRulesError extends Error {}

/** A lazily-loaded, per-data-directory silo: one rules text per owner. */
export class UserRulesStore {
  private file: string;
  private loaded = false;
  private rules = new Map<string, UserRules>();

  constructor(dataDir: string) {
    this.file = path.join(path.resolve(dataDir), "user-rules", "rules.json");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as { rules?: unknown };
      if (Array.isArray(parsed?.rules)) {
        for (const r of parsed.rules as UserRules[]) if (r && typeof r.owner === "string" && typeof r.text === "string") this.rules.set(r.owner, r);
      }
    } catch {
      /* no silo yet */
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    // One record per owner, so the limit only ever trims guests: they share it (capPerOwner).
    const all = capPerOwner([...this.rules.values()], MAX_OWNERS);
    if (all.length < this.rules.size) this.rules = new Map(all.map((r) => [r.owner, r]));
    await writeFile(this.file, JSON.stringify({ version: 1, rules: all }, null, 2), "utf8");
  }

  /** The owner's rules, or undefined when they have none. */
  async get(owner: string): Promise<UserRules | undefined> {
    await this.load();
    return this.rules.get(owner || "local");
  }

  /** Replace the owner's rules. Empty text clears them. Throws UserRulesError on bad input. */
  async set(owner: string, raw: unknown): Promise<UserRules | undefined> {
    if (typeof raw !== "string") throw new UserRulesError("text must be a string");
    const text = raw.replace(/\r\n/g, "\n").trim();
    if (text.length > USER_RULES_MAX) throw new UserRulesError(`user rules are at most ${USER_RULES_MAX} characters`);
    if (SECRETISH.test(text)) throw new UserRulesError("user rules hold guidance, not secrets — keep keys and passwords in the environment");
    if (!text) {
      await this.clear(owner);
      return undefined;
    }
    await this.load();
    const rules: UserRules = { owner: owner || "local", text, updatedAt: new Date().toISOString() };
    this.rules.delete(rules.owner); // re-insert so the newest owners are kept when trimming
    this.rules.set(rules.owner, rules);
    await this.persist();
    return rules;
  }

  async clear(owner: string): Promise<{ cleared: boolean }> {
    await this.load();
    const cleared = this.rules.delete(owner || "local");
    if (cleared) await this.persist();
    return { cleared };
  }
}

/** The prompt block for a person's rules ("" when none). Ends with a blank line so it can prefix a prompt. */
export function userRulesPrompt(text: string | undefined): string {
  const t = (text ?? "").trim();
  return t ? `User rules (standing instructions from the person you are working for; follow them unless the task or a safety rule says otherwise):\n${t}\n\n` : "";
}

/** Fold a person's rules into a run's goal. */
export function withUserRules(goal: string, text: string | undefined): string {
  const block = userRulesPrompt(text).trimEnd();
  return block ? `${goal}\n\n${block}` : goal;
}
