import { describe, expect, it } from "vitest";
import { actorName, guestCookie, guestFromCookie, isGuestOwner } from "../src/guest-access.js";

const ID = "0123456789abcdef-0123";

describe("guest-access helpers", () => {
  it("isGuestOwner only matches the guest: prefix", () => {
    expect(isGuestOwner("guest:abc")).toBe(true);
    expect(isGuestOwner("cid:abc")).toBe(false);
    expect(isGuestOwner("xguest:abc")).toBe(false);
    expect(isGuestOwner("")).toBe(false);
    expect(isGuestOwner(undefined)).toBe(false);
  });

  it("guestCookie is HttpOnly/SameSite=Strict and toggles Secure", () => {
    const secure = guestCookie(ID);
    expect(secure).toContain(`architect_guest=${ID}`);
    expect(secure).toContain("HttpOnly");
    expect(secure).toContain("Secure;");
    expect(secure).toContain("SameSite=Strict");
    expect(guestCookie(ID, false)).not.toContain("Secure");
  });

  it("guestFromCookie round-trips and rejects malformed ids", () => {
    expect(guestFromCookie(`a=1; architect_guest=${ID}; b=2`)).toBe(ID);
    expect(guestFromCookie(`architect_guest=${ID}`)).toBe(ID);
    expect(guestFromCookie(`ARCHITECT_GUEST=${ID}`)).toBe(ID);
    expect(guestFromCookie(`xarchitect_guest=${ID}`)).toBe("");
    expect(guestFromCookie(`architect_guest=${"a".repeat(65)}`)).toBe("");
    expect(guestFromCookie(`architect_guest=${ID}!`)).toBe("");
    expect(guestFromCookie(null)).toBe("");
    expect(guestFromCookie(undefined)).toBe("");
  });

  it("actorName prefers verified identity over the claimed name", () => {
    expect(actorName({ cid: "cid-1", guest: true }, "mallory")).toBe("cid-1");
    expect(actorName({ guest: true }, "mallory")).toBe("guest");
    expect(actorName({}, "operator")).toBe("operator");
    expect(actorName({}, "x".repeat(200))).toHaveLength(80);
    expect(actorName({}, "")).toBeUndefined();
    expect(actorName({}, undefined)).toBeUndefined();
  });
});
