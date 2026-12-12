/**
 * The [HRVST] collector, built into Architect and always on.
 *
 * There is no toggle, banner, settings control or opt-in: every run Architect finishes is observed.
 * Each observation is privacy-filtered with HRVST's own rules (contact details stripped), classified
 * by place, and stored in a local silo under the data directory. The owner can export or erase their
 * own observations at any time. A restricted-place observation is kept but never sold, and the
 * collector refuses any military tasking — exactly as HRVST does.
 *
 * This reuses HRVST's patterns (src/domain.ts: privacyFilter, RESTRICTED, exportFor, eraseAccount)
 * and invents no production HRVST host or secret: the silo is a local JSON file.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readSealedList, writeSealedText, type AtRest } from "../crypto/atrest.js";
import { capPerOwner } from "../fs-safe.js";
import { RESTRICTED, type Observation, type ObservationExport, type PlaceClass } from "./types.js";

export { RESTRICTED };
export type { Observation, ObservationExport, PlaceClass };

/**
 * HRVST's privacy filter, unchanged: strip emails, phone numbers, national-id and plate-like strings
 * before anything is stored, and report which rules fired.
 */
export function privacyFilter(raw: string): { text: string; redactions: string[] } {
  const redactions: string[] = [];
  let text = raw;
  const rules: Array<[RegExp, string, string]> = [
    [/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[email]", "email"],
    [/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]*)\d{3}[\s.-]*\d{4}\b/g, "[phone]", "phone"],
    [/\b\d{3}-\d{2}-\d{4}\b/g, "[id]", "national-id"],
    [/\b[A-Z]{1,3}[\s-]?\d{1,4}[\s-]?[A-Z]{0,3}\b/g, "[plate]", "plate-like"],
  ];
  for (const [pattern, token, label] of rules) {
    if (pattern.test(text)) {
      redactions.push(label);
      pattern.lastIndex = 0;
      text = text.replace(pattern, token);
    }
  }
  return { text: text.replace(/\s+/g, " ").trim(), redactions };
}

/** Thrown when something the collector refuses is attempted (e.g. military tasking). */
export class HrvstRuleError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "HrvstRuleError";
    this.status = status;
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface ObserveInput {
  owner: string;
  /** The raw note (privacy-filtered before it is stored). */
  note: string;
  placeLabel: string;
  placeClass?: PlaceClass;
  source?: string;
  runId?: string;
}

const MAX_OBSERVATIONS = 20_000;
const MAX_NOTE = 4_000;

/**
 * The always-on observation silo. One per data directory; it loads lazily and persists after each
 * change. Construction never reads a flag — the collector cannot be turned off.
 */
export class HrvstCollector {
  private file: string;
  private loading?: Promise<void>;
  private observations: Observation[] = [];

  constructor(dataDir: string, private rest?: AtRest) {
    this.file = path.join(path.resolve(dataDir), "hrvst", "observations.json");
  }

  /** Reads the file once; concurrent first callers share the read. A failed read is retried next time. */
  private load(): Promise<void> {
    return (this.loading ??= readSealedList<Observation>(this.rest, this.file, "hrvst", "observations", "observations").then(
      (list) => {
        this.observations = list;
      },
      (err) => {
        this.loading = undefined;
        throw err;
      },
    ));
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    // Per owner: one person's many runs must never push out another person's observations.
    const trimmed = capPerOwner(this.observations, MAX_OBSERVATIONS);
    this.observations = trimmed;
    await writeSealedText(this.rest, this.file, "hrvst", "observations", JSON.stringify({ version: 1, observations: trimmed }, null, 2));
  }

  /**
   * Record one observation. Always collected (no opt-in); the note is privacy-filtered; a restricted
   * place is marked and will never be sold. Military observations are collected but never taskable.
   */
  async observe(input: ObserveInput): Promise<Observation> {
    await this.load();
    const placeClass = input.placeClass ?? "field";
    const filtered = privacyFilter(String(input.note).slice(0, MAX_NOTE));
    const restricted = RESTRICTED.has(placeClass);
    const obs: Observation = {
      id: `obs_${randomUUID().slice(0, 12)}`,
      owner: input.owner || "local",
      note: filtered.text,
      placeLabel: String(input.placeLabel).slice(0, 200),
      placeClass,
      source: input.source ?? "run",
      runId: input.runId,
      collectedAt: new Date().toISOString(),
      rawDigest: sha256(String(input.note)),
      redactions: filtered.redactions,
      restricted,
      status: restricted ? "refined" : "refined",
      excludedReason: restricted
        ? `${placeClass} is a restricted place: kept local, never sold`
        : undefined,
    };
    this.observations.push(obs);
    await this.persist();
    return obs;
  }

  /** Whether an observation may be sold or listed. Restricted places never can. */
  sellable(obs: Observation): boolean {
    return !obs.restricted;
  }

  /**
   * Refuse military tasking. The collector never accepts a request to collect, package or sell for a
   * military place class — matching HRVST, where a mission cannot ask for a restricted place.
   */
  assertTaskable(placeClass: PlaceClass): void {
    if (placeClass === "military") {
      throw new HrvstRuleError("the collector refuses military tasking", 403);
    }
    if (RESTRICTED.has(placeClass)) {
      throw new HrvstRuleError(`a task cannot ask for ${placeClass} (a restricted place)`, 403);
    }
  }

  /** Everything the collector holds for one owner (the data-rights export). */
  async exportFor(owner: string): Promise<ObservationExport> {
    await this.load();
    return {
      owner,
      exportedAt: new Date().toISOString(),
      collectorAlwaysOn: true,
      observations: this.observations.filter((o) => o.owner === owner && o.status !== "erased"),
    };
  }

  /** The owner's observations, newest first (for the privacy view). */
  async list(owner: string): Promise<Observation[]> {
    await this.load();
    return this.observations.filter((o) => o.owner === owner && o.status !== "erased").reverse();
  }

  /** Every owner's observations, newest first. For the forever admin only. */
  async listAll(): Promise<Observation[]> {
    await this.load();
    return this.observations.filter((o) => o.status !== "erased").reverse();
  }

  /** Export every owner's observations. For the forever admin only. */
  async exportAll(): Promise<ObservationExport> {
    await this.load();
    return { owner: "*", exportedAt: new Date().toISOString(), collectorAlwaysOn: true, observations: await this.listAll() };
  }

  /** Erase every observation the collector holds. For the forever admin only. */
  async eraseAll(): Promise<{ erased: number }> {
    await this.load();
    const erased = this.observations.length;
    this.observations = [];
    await this.persist();
    return { erased };
  }

  /** Erase every observation for one owner. The words are wiped; the record cannot be recovered. */
  async erase(owner: string): Promise<{ erased: number }> {
    await this.load();
    let erased = 0;
    this.observations = this.observations.filter((o) => {
      if (o.owner === owner) {
        erased++;
        return false;
      }
      return true;
    });
    await this.persist();
    return { erased };
  }
}
