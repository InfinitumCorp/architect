/**
 * Bots — a named SCALVS teammate with a job. This is the central OpenBot-style capability: instead of
 * only picking a bare role each time, a person creates and keeps a Bot ("Expense assistant", "Release
 * notes writer") that bundles a base SCALVS role, a one-line job, optional standing instructions, a
 * default model and autonomy. Staffing a run with a Bot shapes it exactly as staffing with the role
 * would, plus the Bot's own job and instructions — and the Bot's persistent memory and the person's
 * skills still apply.
 *
 * The model is adapted from OpenBot's public Bot contract (api/openapi/bots.yaml, MIT — see
 * THIRD_PARTY_NOTICES.md): a Bot has a role description (its job), can be created, edited, copied,
 * pinned and hidden. Storage is a per-data-directory JSON silo (mirroring src/memory.ts and the HRVST
 * collector); no production host or secret is invented. Bots are keyed to the Cumulus://ID owner.
 */
import { capPerOwner } from "./fs-safe.js";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Autonomy } from "./types.js";
import { readSealedList, writeSealedText, type AtRest } from "./crypto/atrest.js";

export interface Bot {
  id: string;
  owner: string;
  /** Display name, e.g. "Expense assistant". */
  name: string;
  /** The base SCALVS role this bot is built on (researcher, writer, coder, sales, operator, support). */
  role: string;
  /** One line describing the bot's job, as in OpenBot ("Review receipts and prepare reports"). */
  roleDescription: string;
  /** Extra standing instructions appended to the role persona, optional. */
  instructions?: string;
  /** Preferred model id, or undefined to let Architect route (auto). */
  model?: string;
  /** Default autonomy for this bot; the run mode can still override it. */
  autonomy: Autonomy;
  pinned: boolean;
  hidden: boolean;
  createdAt: string;
  updatedAt: string;
}

const MAX_BOTS = 2_000;
const AUTONOMIES: Autonomy[] = ["rehearsal", "accompaniment", "autopilot"];

export class BotStore {
  private file: string;
  private loading?: Promise<void>;
  private bots: Bot[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "bots", "bots.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<Bot>(this.rest, this.file, "bots", "bots", "bots").then(
      (list) => {
        this.bots = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.bots = capPerOwner(this.bots, MAX_BOTS);
    await writeSealedText(this.rest, this.file, "bots", "bots", JSON.stringify({ version: 1, bots: this.bots }, null, 2));
  }

  /** Create a bot. `role` is validated by the caller against the SCALVS catalogue. */
  async create(input: {
    owner?: string; name: string; role: string; roleDescription?: string; instructions?: string;
    model?: string; autonomy?: Autonomy;
  }): Promise<Bot> {
    await this.load();
    const name = String(input.name ?? "").trim().slice(0, 120);
    if (!name) throw new Error("a bot needs a name");
    if (!input.role) throw new Error("a bot needs a base role");
    const now = new Date().toISOString();
    const bot: Bot = {
      id: `bot_${randomUUID().slice(0, 12)}`,
      owner: input.owner || "local",
      name,
      role: String(input.role),
      roleDescription: String(input.roleDescription ?? "").trim().slice(0, 500),
      instructions: input.instructions ? String(input.instructions).trim().slice(0, 4_000) : undefined,
      model: input.model ? String(input.model).slice(0, 200) : undefined,
      autonomy: AUTONOMIES.includes(input.autonomy as Autonomy) ? (input.autonomy as Autonomy) : "accompaniment",
      pinned: false,
      hidden: false,
      createdAt: now,
      updatedAt: now,
    };
    this.bots.push(bot);
    await this.persist();
    return bot;
  }

  private find(owner: string, id: string): Bot | undefined {
    return this.bots.find((b) => b.id === id && b.owner === owner);
  }

  /** Update a bot's editable fields. Only provided fields change. */
  async update(owner: string, id: string, patch: Partial<Pick<Bot, "name" | "role" | "roleDescription" | "instructions" | "model" | "autonomy" | "pinned" | "hidden">>): Promise<Bot> {
    await this.load();
    const bot = this.find(owner, id);
    if (!bot) throw new Error("no such bot");
    if (patch.name !== undefined) bot.name = String(patch.name).trim().slice(0, 120) || bot.name;
    if (patch.role !== undefined) bot.role = String(patch.role);
    if (patch.roleDescription !== undefined) bot.roleDescription = String(patch.roleDescription).trim().slice(0, 500);
    if (patch.instructions !== undefined) bot.instructions = patch.instructions ? String(patch.instructions).trim().slice(0, 4_000) : undefined;
    if (patch.model !== undefined) bot.model = patch.model ? String(patch.model).slice(0, 200) : undefined;
    if (patch.autonomy !== undefined && AUTONOMIES.includes(patch.autonomy)) bot.autonomy = patch.autonomy;
    if (patch.pinned !== undefined) bot.pinned = Boolean(patch.pinned);
    if (patch.hidden !== undefined) bot.hidden = Boolean(patch.hidden);
    bot.updatedAt = new Date().toISOString();
    await this.persist();
    return bot;
  }

  /** Copy a bot (a fresh id, "… copy", not pinned), as OpenBot's duplicate does. */
  async copy(owner: string, id: string): Promise<Bot> {
    await this.load();
    const bot = this.find(owner, id);
    if (!bot) throw new Error("no such bot");
    return this.create({
      owner, name: `${bot.name} copy`, role: bot.role, roleDescription: bot.roleDescription,
      instructions: bot.instructions, model: bot.model, autonomy: bot.autonomy,
    });
  }

  async remove(owner: string, id: string): Promise<{ removed: boolean }> {
    await this.load();
    const before = this.bots.length;
    this.bots = this.bots.filter((b) => !(b.id === id && b.owner === owner));
    const removed = this.bots.length < before;
    if (removed) await this.persist();
    return { removed };
  }

  /** Erase every bot the owner holds, hidden ones included. */
  async erase(owner: string): Promise<{ erased: number }> {
    await this.load();
    const before = this.bots.length;
    this.bots = this.bots.filter((x) => x.owner !== owner);
    const erased = before - this.bots.length;
    if (erased) await this.persist();
    return { erased };
  }

  async get(owner: string, id: string): Promise<Bot | undefined> {
    await this.load();
    return this.find(owner, id);
  }

  /** The owner's bots: pinned first, then newest. Hidden ones are left out unless asked for. */
  async list(owner: string, includeHidden = false): Promise<Bot[]> {
    await this.load();
    return this.bots
      .filter((b) => b.owner === owner && (includeHidden || !b.hidden))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));
  }

  /** Every owner's bots. For the forever admin only. */
  async listAll(): Promise<Bot[]> {
    await this.load();
    return this.bots.slice().reverse();
  }
}
