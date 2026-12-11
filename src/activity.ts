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
import { capPerOwner } from "./fs-safe.js";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedList, writeSealedText, type AtRest } from "./crypto/atrest.js";

export type ActivityKind =
  | "run.started"
  | "memory.remembered"
  | "memory.forgotten"
  | "memory.erased"
  | "skill.saved"
  | "skill.removed"
  | "user-rules.saved";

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
  private loading?: Promise<void>;
  private entries: ActivityEntry[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "activity", "activity.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<ActivityEntry>(this.rest, this.file, "activity", "activity", "entries").then(
      (list) => {
        this.entries = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.entries = capPerOwner(this.entries, MAX_ENTRIES);
    await writeSealedText(this.rest, this.file, "activity", "activity", JSON.stringify({ version: 1, entries: this.entries }, null, 2));
  }

  /** Record one entry. Never throws for a bad shape — the trail must not break the thing it records. */
  async record(input: { owner?: string; kind: ActivityKind; text: string; runId?: string; agent?: string }): Promise<ActivityEntry> {
    const entry: ActivityEntry = {
      id: `act_${randomUUID().slice(0, 12)}`,
      owner: input.owner || "local",
      kind: input.kind,
      text: String(input.text ?? "").slice(0, MAX_TEXT),
      runId: input.runId,
      agent: input.agent,
      at: new Date().toISOString(),
    };
    try {
      await this.load();
      this.entries.push(entry);
      await this.persist();
    } catch (err) {
      console.warn(`[architect] activity not recorded: ${err instanceof Error ? err.message : err}`);
    }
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
