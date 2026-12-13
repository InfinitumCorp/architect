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

export const guestCookie = (id: string): string =>
  `${GUEST_COOKIE}=${id}; Path=/v1; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`;

export function guestFromCookie(header: string | null | undefined): string {
  return new RegExp(`(?:^|;)\\s*${GUEST_COOKIE}=([a-z0-9-]{16,64})(?:;|$)`, "i").exec(header ?? "")?.[1] ?? "";
}
