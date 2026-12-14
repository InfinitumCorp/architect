/**
 * Signed-out guests on a shared server. A guest has a private bucket (`guest:<id>`, see src/cid.ts)
 * and runs without the server owner's credentials.
 */
import type { Permission } from "./types.js";

/** Nothing that reaches the owner's repository, workspace, shell or other Infinitum products. */
export const GUEST_PERMISSIONS: readonly Permission[] = ["browser", "http.read", "http.write"];

export const isGuestOwner = (owner: string | undefined): boolean => Boolean(owner?.startsWith("guest:"));

/** EventSource and <img> cannot set x-architect-guest, so the browser also keeps the id in this cookie. */
const GUEST_COOKIE = "architect_guest";

export const guestCookie = (id: string, secure = true): string =>
  `${GUEST_COOKIE}=${id}; Path=/v1; Max-Age=31536000; HttpOnly; ${secure ? "Secure; " : ""}SameSite=Strict`;

/**
 * The only /v1 routes a guest reaches on `architect serve`; everything else there acts on the operator's
 * computer, project or shared settings. Each of these is either public or scoped to the caller.
 */
export const GUEST_SERVER_ROUTES: ReadonlySet<string> = new Set([
  "me", "models", "runs", "approvals", "knowledge", "scalvs", "search", "conjure",
  "memory", "skills", "activity", "bots", "connections", "user-rules", "hrvst", "account",
]);

export function guestFromCookie(header: string | null | undefined): string {
  return new RegExp(`(?:^|;)\\s*${GUEST_COOKIE}=([a-z0-9-]{16,64})(?:;|$)`, "i").exec(header ?? "")?.[1] ?? "";
}

/**
 * The name recorded on a plan approval, comment or decision. A verified identity wins over the
 * client-sent "by": a signed-in person is their Cumulus ID and a guest is "guest". Only the
 * operator (machine token or local use) may name itself.
 */
export function actorName(who: { cid?: string; guest?: boolean }, claimed: unknown): string | undefined {
  if (who.cid) return who.cid;
  if (who.guest) return "guest";
  return claimed ? String(claimed).slice(0, 80) : undefined;
}

/**
 * True for the requests that spend the operator's model or search budget (and, for runs, leave a new
 * record or more work behind): a new run, recover, encore, search and forecasts. `parts` is the path
 * split on "/" without empty pieces, starting with "v1".
 */
export function startsPaidWork(method: string | undefined, parts: readonly string[]): boolean {
  if (method !== "POST") return false;
  const [, resource, id, action] = parts;
  if (resource === "runs") return !id || action === "recover" || action === "encore";
  return resource === "search" || resource === "conjure";
}

/**
 * How many such requests one address may make as a guest in an hour:
 * `ARCHITECT_GUEST_TASKS_PER_HOUR` when it is a positive integer, otherwise 60. `off` or `0` disables it.
 */
export function guestTaskLimitFromEnv(value: string | undefined): number | undefined {
  const raw = value?.trim().toLowerCase();
  if (raw === "off" || raw === "0") return undefined;
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? n : 60;
}

export const GUEST_TASK_LIMIT_MESSAGE = "guest limit reached; sign in with Cumulus ID or try again later";
