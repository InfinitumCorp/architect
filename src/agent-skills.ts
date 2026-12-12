/**
 * Reusable SCALVS skills — another OpenBot-style capability: a person saves a named instruction once
 * and invokes it with a slash command in any task. "/standup" might expand to "Summarise what changed
 * in the repo since yesterday and draft a standup note." The slug is the command; the body is prepended
 * to whatever else the person types, so "/standup also mention the release" works.
 *
 * This is the "slash-command" kind of skill. Storage is a per-data-directory JSON silo (mirroring
 * src/memory.ts and the HRVST collector) — no production host or secret is invented. Skills are keyed
 * to the Cumulus://ID owner; the forever admin can see every owner's.
 */
import { capPerOwner } from "./fs-safe.js";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedList, writeSealedText, type AtRest } from "./crypto/atrest.js";

export interface AgentSkill {
  id: string;
  owner: string;
  /** Slug used as the slash command, e.g. "standup" → /standup. Lowercase, a–z 0–9 and dashes. */
  name: string;
  /** A short human title for the list. */
  title: string;
  /** The instruction the slash command expands to. */
  body: string;
  createdAt: string;
}

const MAX_SKILLS = 2_000;
const MAX_BODY = 8_000;
/** Built-in slash commands a user skill must not shadow (see src/agentic.ts COMMANDS). */
export const RESERVED_SLUGS = new Set(["plan", "fast", "rehearse", "rehearsal", "autopilot", "browser", "ask", "auto"]);

/** Normalise a name into a slash-command slug. Returns "" when nothing usable remains. */
export function slugify(name: string): string {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

export class AgentSkillStore {
  private file: string;
  private loading?: Promise<void>;
  private skills: AgentSkill[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "skills", "skills.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<AgentSkill>(this.rest, this.file, "skills", "skills", "skills").then(
      (list) => {
        this.skills = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.skills = capPerOwner(this.skills, MAX_SKILLS);
    await writeSealedText(this.rest, this.file, "skills", "skills", JSON.stringify({ version: 1, skills: this.skills }, null, 2));
  }

  /** Save a skill. A new name for this owner adds one; an existing name replaces its body/title. */
  async save(input: { owner?: string; name: string; title?: string; body: string }): Promise<AgentSkill> {
    await this.load();
    const owner = input.owner || "local";
    const name = slugify(input.name);
    if (!name) throw new Error("a skill needs a name (letters, numbers or dashes)");
    if (RESERVED_SLUGS.has(name)) throw new Error(`"/${name}" is a built-in command — pick another name`);
    const body = String(input.body ?? "").trim().slice(0, MAX_BODY);
    if (!body) throw new Error("a skill needs some instructions");
    const existing = this.skills.find((s) => s.owner === owner && s.name === name);
    if (existing) {
      existing.title = String(input.title || existing.title || name).slice(0, 120);
      existing.body = body;
      await this.persist();
      return existing;
    }
    const skill: AgentSkill = {
      id: `skl_${randomUUID().slice(0, 12)}`,
      owner,
      name,
      title: String(input.title || name).slice(0, 120),
      body,
      createdAt: new Date().toISOString(),
    };
    this.skills.push(skill);
    await this.persist();
    return skill;
  }

  async remove(owner: string, id: string): Promise<{ removed: boolean }> {
    await this.load();
    const before = this.skills.length;
    this.skills = this.skills.filter((s) => !(s.id === id && s.owner === owner));
    const removed = this.skills.length < before;
    if (removed) await this.persist();
    return { removed };
  }

  /** The owner's skills, newest first. */
  async list(owner: string): Promise<AgentSkill[]> {
    await this.load();
    return this.skills.filter((s) => s.owner === owner).reverse();
  }

  /** Look up one skill by its slash-command slug, for this owner. */
  async get(owner: string, name: string): Promise<AgentSkill | undefined> {
    await this.load();
    const slug = slugify(name);
    return this.skills.find((s) => s.owner === owner && s.name === slug);
  }

  /** Every owner's skills, newest first. For the forever admin only. */
  async listAll(): Promise<AgentSkill[]> {
    await this.load();
    return this.skills.slice().reverse();
  }
}

/**
 * If a goal begins with a saved skill's slash command, expand it: the skill body, then any text the
 * person typed after the command. Returns the goal unchanged when it does not start with this skill.
 */
export function expandSkill(goal: string, skill: AgentSkill): string {
  // Leading whitespace is ignored, as leadingSlug ignores it when the skill is looked up.
  const text = goal.trimStart();
  const m = /^\/([a-z0-9][a-z0-9-]*)\b[ \t]*/i.exec(text);
  if (!m || slugify(m[1]!) !== skill.name) return goal;
  const rest = text.slice(m[0].length).trim();
  return rest ? `${skill.body}\n\n${rest}` : skill.body;
}

/** The slug at the start of a goal, if any (so the caller can look up a matching skill). */
export function leadingSlug(goal: string): string | null {
  const m = /^\/([a-z0-9][a-z0-9-]*)\b/i.exec(goal.trim());
  return m ? slugify(m[1]!) : null;
}
