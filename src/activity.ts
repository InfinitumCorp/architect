/**
 * An activity / audit trail — another OpenBot-style capability: a plain record of what happened, so a
 * person can see what their agents and they themselves did. Architect writes an entry when a run is
 * started (and with which agent, team or skill), and when memory or a skill changes. Entries are keyed
 * to the Cumulus://ID owner; the forever admin can read across every owner.
 *
 * Storage is a per-data-directory JSON silo (mirroring src/memory.ts and the HRVST collector) — no
 * production host or secret is invented. The trail is append-only from the caller's point of view; the
 * owner may clear their own.
 */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedText, writeSealedText, type AtRest } from "./crypto/atrest.js";

export type ActivityKind =
  | "run.started"
  | "memory.remembered"
  | "memory.forgotten"
  | "memory.erased"
  | "skill.saved"
  | "skill.removed";

export interface ActivityEntry {
  id: string;
  owner: string;
  kind: ActivityKind;
  /** A short human line describing what happened. */
  text: string;
  /** The run this entry is about, when any. */
  runId?: string;
  /** The SCALVS agent involved, when any. */
  agent?: string;
  at: string;
}

const MAX_ENTRIES = 20_000;
const MAX_TEXT = 500;

export class ActivityLog {
  private file: string;
  private loaded = false;
  private entries: ActivityEntry[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "activity", "activity.json");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await readSealedText(this.rest, this.file, "activity", "activity");
      const parsed = JSON.parse(raw ?? "");
      if (Array.isArray(parsed?.entries)) this.entries = parsed.entries;
    } catch { /* no silo yet */ }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.entries = this.entries.slice(-MAX_ENTRIES);
    await writeSealedText(this.rest, this.file, "activity", "activity", JSON.stringify({ version: 1, entries: this.entries }, null, 2));
  }

  /** Record one entry. Never throws for a bad shape — the trail must not break the thing it records. */
  async record(input: { owner?: string; kind: ActivityKind; text: string; runId?: string; agent?: string }): Promise<ActivityEntry> {
    await this.load();
    const entry: ActivityEntry = {
      id: `act_${randomUUID().slice(0, 12)}`,
      owner: input.owner || "local",
      kind: input.kind,
      text: String(input.text ?? "").slice(0, MAX_TEXT),
      runId: input.runId,
      agent: input.agent,
      at: new Date().toISOString(),
    };
    this.entries.push(entry);
    await this.persist();
    return entry;
  }

  /** The owner's entries, newest first. */
  async list(owner: string, limit = 200): Promise<ActivityEntry[]> {
    await this.load();
    return this.entries.filter((e) => e.owner === owner).reverse().slice(0, Math.min(Math.max(limit, 1), 1000));
  }

  /** Every owner's entries, newest first. For the forever admin only. */
  async listAll(limit = 200): Promise<ActivityEntry[]> {
    await this.load();
    return this.entries.slice().reverse().slice(0, Math.min(Math.max(limit, 1), 1000));
  }

  /** Clear the owner's trail. */
  async clear(owner: string): Promise<{ cleared: number }> {
    await this.load();
    let cleared = 0;
    this.entries = this.entries.filter((e) => (e.owner === owner ? (cleared++, false) : true));
    if (cleared) await this.persist();
    return { cleared };
  }
}
