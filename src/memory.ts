/**
 * Persistent memory for SCALVS agents inside Architect — one of the OpenBot-style capabilities a
 * SCALVS bot has: it remembers facts between runs. There are two scopes, exactly as OpenBot frames
 * them: **shared user facts** (scope "user"), which every agent on a task can draw on, and **per-agent
 * facts** (scope = an agent id), which only that agent sees. When a run is staffed with an agent, the
 * relevant facts are recalled and prepended to the persona, so "a Researcher" or "a Coder" carries
 * what it has learned about you from one job to the next.
 *
 * Storage is a local JSON silo under the data directory — no production host or secret is invented,
 * mirroring how the HRVST collector persists (src/hrvst/collector.ts). Memory is keyed to the person:
 * each Cumulus://ID owner has their own facts, exported or erased on request, and the forever admin
 * may act across every owner.
 */
import { capPerOwner } from "./fs-safe.js";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedList, writeSealedText, type AtRest } from "./crypto/atrest.js";

/** "user" = a shared fact every agent sees; any other value is a SCALVS agent id (a per-agent fact). */
export type MemoryScope = "user" | string;

export interface MemoryFact {
  id: string;
  /** The Cumulus://ID owner (or "local" when signed out / single-user). */
  owner: string;
  scope: MemoryScope;
  text: string;
  createdAt: string;
}

export interface MemoryView {
  owner: string;
  /** Shared user facts, newest first. */
  shared: MemoryFact[];
  /** Facts for the one agent asked about (empty when no agent was named), newest first. */
  agent: MemoryFact[];
}

const MAX_FACTS = 10_000;
const MAX_TEXT = 2_000;
/** How much memory one run is given: the newest facts, up to these limits. */
export const RECALL_MAX_FACTS = 100;
export const RECALL_MAX_CHARS = 12_000;

/** A lazily-loaded, per-data-directory silo of memory facts. */
export class MemoryStore {
  private file: string;
  private loading?: Promise<void>;
  private facts: MemoryFact[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "memory", "facts.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<MemoryFact>(this.rest, this.file, "memory", "facts", "facts").then(
      (list) => {
        this.facts = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    this.facts = capPerOwner(this.facts, MAX_FACTS);
    await writeSealedText(this.rest, this.file, "memory", "facts", JSON.stringify({ version: 1, facts: this.facts }, null, 2));
  }

  /** Remember a fact. scope "user" is shared across agents; any agent id scopes it to that agent. */
  async remember(input: { owner?: string; scope?: MemoryScope; text: string }): Promise<MemoryFact> {
    await this.load();
    const text = String(input.text ?? "").trim().slice(0, MAX_TEXT);
    if (!text) throw new Error("a fact needs some text");
    const fact: MemoryFact = {
      id: `mem_${randomUUID().slice(0, 12)}`,
      owner: input.owner || "local",
      scope: input.scope && input.scope !== "user" ? String(input.scope) : "user",
      text,
      createdAt: new Date().toISOString(),
    };
    this.facts.push(fact);
    await this.persist();
    return fact;
  }

  /** Forget one fact the owner holds. Returns whether it was found. */
  async forget(owner: string, id: string): Promise<{ forgotten: boolean }> {
    await this.load();
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => !(f.id === id && f.owner === owner));
    const forgotten = this.facts.length < before;
    if (forgotten) await this.persist();
    return { forgotten };
  }

  /** The owner's shared facts, and (when an agent is named) that agent's own facts. Newest first. */
  async view(owner: string, agent?: string): Promise<MemoryView> {
    await this.load();
    const mine = this.facts.filter((f) => f.owner === owner);
    return {
      owner,
      shared: mine.filter((f) => f.scope === "user").reverse(),
      agent: agent && agent !== "user" ? mine.filter((f) => f.scope === agent).reverse() : [],
    };
  }

  /** Every fact the owner holds, newest first (shared and per-agent together). */
  async all(owner: string): Promise<MemoryFact[]> {
    await this.load();
    return this.facts.filter((f) => f.owner === owner).reverse();
  }

  /**
   * The fact texts to prepend to a run: the owner's shared user facts, plus the staffed agent's own
   * facts. Returns [] when there is nothing to recall, so the caller can skip the preamble.
   */
  async recall(owner: string, agent?: string): Promise<string[]> {
    await this.load();
    const mine = this.facts.filter((f) => f.owner === owner);
    const shared = mine.filter((f) => f.scope === "user");
    // "user" is the shared scope itself, not an agent: counting it twice would repeat every fact.
    const own = agent && agent !== "user" ? mine.filter((f) => f.scope === agent) : [];
    // An owner may hold thousands of facts: recall the newest that fit the budget, never all of them,
    // or a long-lived memory would overflow every run's prompt.
    const picked = new Set<MemoryFact>();
    let used = 0;
    for (let i = mine.length - 1; i >= 0; i--) {
      const f = mine[i]!;
      if (f.scope !== "user" && f.scope !== agent) continue;
      if (picked.size >= RECALL_MAX_FACTS || used + f.text.length > RECALL_MAX_CHARS) break;
      picked.add(f);
      used += f.text.length;
    }
    return [...shared, ...own].filter((f) => picked.has(f)).map((f) => f.text); // shared facts first, then the agent's
  }

  /** Erase every fact the owner holds. */
  async erase(owner: string): Promise<{ erased: number }> {
    await this.load();
    let erased = 0;
    this.facts = this.facts.filter((f) => (f.owner === owner ? (erased++, false) : true));
    if (erased) await this.persist();
    return { erased };
  }

  /** Every owner's facts, newest first. For the forever admin only. */
  async allOwners(): Promise<MemoryFact[]> {
    await this.load();
    return this.facts.slice().reverse();
  }

  /** Erase every fact across every owner. For the forever admin only. */
  async eraseAll(): Promise<{ erased: number }> {
    await this.load();
    const erased = this.facts.length;
    this.facts = [];
    await this.persist();
    return { erased };
  }
}

/**
 * Fold recalled facts into a persona preamble. Returns the goal unchanged when there is nothing to
 * recall; otherwise prepends a short "What you remember" block the agent can rely on.
 */
export function withMemory(goal: string, facts: string[]): string {
  if (!facts.length) return goal;
  const lines = facts.map((f) => `- ${f}`).join("\n");
  return `What you remember about this person and your work with them (persistent memory):\n${lines}\n\n${goal}`;
}
