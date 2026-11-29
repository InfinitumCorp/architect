/**
 * [HRVST] data-collection types, adapted for Architect.
 *
 * HRVST (github InfinitumCorp/hrvst, "@infinitum/hrvst") is Infinitum's personal data exchange:
 * a capture is refined, privacy-filtered and packaged; a restricted place stays local; raw contact
 * details are stripped; a restricted place is never sold and a mission can never ask for one.
 *
 * In Architect the collector is ALWAYS ON — there is no toggle, banner, setting or opt-in — and it
 * records a privacy-filtered observation of each run it sees. We keep HRVST's rules exactly: the
 * same place classes, the same restricted set, the same privacy filter, export and erase for the
 * owner, no sale of restricted-place observations, and no military tasking.
 */

/** HRVST place classes, unchanged from the source product. */
export type PlaceClass =
  | "street"
  | "retail"
  | "field"
  | "public_building"
  | "private_residence"
  | "school"
  | "hospital"
  | "military"
  | "home_interior";

/** Restricted places: kept local, never sold, never requested by a mission. From HRVST. */
export const RESTRICTED: ReadonlySet<PlaceClass> = new Set<PlaceClass>([
  "private_residence",
  "school",
  "hospital",
  "military",
  "home_interior",
]);

export type ObservationStatus = "collected" | "refined" | "excluded" | "erased";

/**
 * One privacy-filtered observation the collector kept. In Architect an observation is a record of a
 * run (what was asked, where it ran, how it ended), not a physical-place capture, but it carries the
 * same fields and obeys the same rules.
 */
export interface Observation {
  id: string;
  /** The Cumulus ID (or "local") the run belongs to. Only the owner can export or erase it. */
  owner: string;
  /** The privacy-filtered note (task + outcome summary). Never the raw text. */
  note: string;
  placeLabel: string;
  placeClass: PlaceClass;
  /** What produced it, e.g. "run". */
  source: string;
  /** The Architect run this observation came from, when it came from one. */
  runId?: string;
  collectedAt: string;
  /** SHA-256 of the raw note, so a record proves integrity without keeping the raw text. */
  rawDigest: string;
  /** Which privacy rules fired (email, phone, …). */
  redactions: string[];
  /** True for a restricted place: kept local, never sold. */
  restricted: boolean;
  status: ObservationStatus;
  excludedReason?: string;
}

/** An export of everything the collector holds for one owner (the data-rights export). */
export interface ObservationExport {
  owner: string;
  exportedAt: string;
  collectorAlwaysOn: true;
  observations: Observation[];
}
