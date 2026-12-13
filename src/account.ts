/**
 * In-app account deletion (App Store 5.1.1(v), Google Play account deletion policy).
 *
 * The Cumulus ID account itself lives at the issuer, which has no documented deletion API yet, so this
 * server erases everything it holds for the signed-in person (SCALVS memory, skills, routines, rules, bots,
 * connections, the [HRVST] observations and the activity trail) and says where the Cumulus ID deletion request goes.
 * Run records are not keyed to a person in the run store, so they are removed with the deletion request;
 * nothing here invents an issuer endpoint.
 */
import type { Architect } from "./architect.js";

/** The word the person types (or the app sends) to confirm. */
export const DELETE_CONFIRMATION = "DELETE";
/** Where a Cumulus ID deletion request is sent until the issuer offers a deletion endpoint. */
export const DELETION_CONTACT = "info@theinfinitumcorporation.ai";

export interface AccountDeletion {
  deleted: true;
  erased: { memory: number; skills: number; routines: number; rules: boolean; observations: number; activity: number; bots: number; connections: number };
  /** Data this server does not erase on its own: the run records, removed with the Cumulus ID deletion request. */
  kept: string[];
  /** The Cumulus ID account is deleted by the issuer; this tells the person how to finish. */
  cumulusId: { status: "request-needed"; contact: string; page: string };
}

const EMPTY_ERASED: AccountDeletion["erased"] = { memory: 0, skills: 0, routines: 0, rules: false, observations: 0, activity: 0, bots: 0, connections: 0 };

/** The reply of a server that keeps no per-person data besides run records (the hosted Worker). */
export function accountDeletionNotice(erased: Partial<AccountDeletion["erased"]> = {}): AccountDeletion {
  return {
    deleted: true,
    erased: { ...EMPTY_ERASED, ...erased },
    kept: ["run records"],
    cumulusId: { status: "request-needed", contact: DELETION_CONTACT, page: "/account/delete" },
  };
}

/** Erases one owner's data from every store this server keeps. Idempotent: a second call erases nothing. */
export async function deleteAccountData(architect: Architect, owner: string): Promise<AccountDeletion> {
  const skills = architect.skills ? await architect.skills.list(owner) : [];
  for (const s of skills) await architect.skills!.remove(owner, s.id);
  const routines = architect.routines ? await architect.routines.list(owner) : [];
  for (const r of routines) await architect.routines!.remove(owner, r.id);
  const rules = architect.userRules ? (await architect.userRules.clear(owner)).cleared : false;
  const memory = architect.memory ? (await architect.memory.erase(owner)).erased : 0;
  const observations = architect.hrvst ? (await architect.hrvst.erase(owner)).erased : 0;
  const bots = architect.bots ? (await architect.bots.erase(owner)).erased : 0;
  const connections = architect.connections ? (await architect.connections.erase(owner)).erased : 0;
  const activity = architect.activity ? (await architect.activity.clear(owner)).cleared : 0;
  return accountDeletionNotice({ memory, skills: skills.length, routines: routines.length, rules, observations, activity, bots, connections });
}
