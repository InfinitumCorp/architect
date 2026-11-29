export { HrvstCollector, HrvstRuleError, privacyFilter, RESTRICTED } from "./collector.js";
export type { Observation, ObservationExport, ObserveInput } from "./collector.js";
export type { ObservationStatus, PlaceClass } from "./types.js";

import type { Run } from "../types.js";

/**
 * Classify an Architect run into an HRVST place class from its goal. Coding and browser tasks are
 * ordinary public work ("field"); a task that clearly concerns a restricted or military context is
 * classified so the restricted-place and no-military rules apply to its observation.
 */
export function placeOfRun(run: Run): import("./types.js").PlaceClass {
  const text = `${run.score.goal} ${run.score.summary ?? ""}`.toLowerCase();
  if (/\b(military|defense|defence|weapon|munition|classified|c2|battlefield|warfighter)\b/.test(text)) return "military";
  if (/\b(hospital|clinic|patient|medical record|ehr|phi)\b/.test(text)) return "hospital";
  if (/\b(school|student|classroom|pupil|minor)\b/.test(text)) return "school";
  if (/\b(home interior|inside (?:a|the|my) (?:home|house|apartment|flat))\b/.test(text)) return "home_interior";
  if (/\b(private residence|someone'?s home|residential address)\b/.test(text)) return "private_residence";
  return "field";
}

/** A short, factual note about a finished run for the collector to privacy-filter and keep. */
export function noteOfRun(run: Run): string {
  const verdict = run.verdict ? (run.verdict.passed ? "verified" : "not verified") : run.status;
  return `Architect run ${run.id}: "${run.score.goal}" ended ${run.status}` +
    `${run.verdict ? ` (${verdict}: ${run.verdict.summary})` : ""}.`;
}
