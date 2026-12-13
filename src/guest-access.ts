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
