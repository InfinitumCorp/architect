import { describe, expect, it } from "vitest";
import { GeoIpList, GeoSiteList, normalizeDomain, type GeoIpEntry } from "../src/geo/dat.js";

const v4 = (s: string) => Uint8Array.from(s.split(".").map(Number));
const e = (country: string, cidrs: [string, number][], inverse = false): GeoIpEntry => ({
  country,
  inverse,
  cidrs: cidrs.map(([ip, prefix]) => ({ ip: v4(ip), prefix })),
});

describe("GeoIpList.countryFor", () => {
  it("prefers the longest matching prefix across entries", () => {
    const list = new GeoIpList([e("AA", [["10.0.0.0", 8]]), e("BB", [["10.1.0.0", 16]]), e("CC", [["10.1.2.0", 24]])]);
    expect(list.countryFor("10.1.2.3")).toBe("CC");
    expect(list.countryFor("10.1.9.9")).toBe("BB");
    expect(list.countryFor("10.9.9.9")).toBe("AA");
    expect(list.countryFor("11.0.0.1")).toBeUndefined();
  });

  it("matches CIDRs shorter than /8 that span several first octets", () => {
    const list = new GeoIpList([e("WW", [["64.0.0.0", 2]])]);
    expect(list.countryFor("64.1.1.1")).toBe("WW");
    expect(list.countryFor("127.255.255.255")).toBe("WW");
    expect(list.countryFor("128.0.0.1")).toBeUndefined();
  });

  it("lets a positive match beat an inverse entry and skips entries without a country", () => {
    const list = new GeoIpList([e("", [["1.0.0.0", 8]]), e("PP", [["1.2.3.0", 24]]), e("NOT", [["9.0.0.0", 8]], true)]);
    expect(list.countryFor("1.2.3.4")).toBe("PP");
    expect(list.countryFor("1.9.9.9")).toBe("NOT");
    expect(list.countryFor("9.1.1.1")).toBeUndefined();
  });

  it("does not apply an IPv4-only inverse entry to IPv6 addresses", () => {
    const list = new GeoIpList([e("NOT", [["9.0.0.0", 8]], true)]);
    expect(list.countryFor("2001:db8::1")).toBeUndefined();
  });
});

describe("normalizeDomain", () => {
  it("lowercases, trims, strips trailing dot and URL wrapping", () => {
    expect(normalizeDomain("  Example.COM. ")).toBe("example.com");
    expect(normalizeDomain("https://Sub.Example.com:8443/a?b")).toBe("sub.example.com");
    expect(normalizeDomain("[::1]")).toBe("::1");
    expect(normalizeDomain("   ")).toBe("");
  });
});

describe("GeoSiteList", () => {
  it("ignores invalid or oversized regex rules and empty values without throwing", () => {
    const site = new GeoSiteList([
      { category: "x", domains: [{ type: 1, value: "(" }, { type: 1, value: "a".repeat(600) }, { type: 2, value: "  " }, { type: 2, value: "ok.com" }] },
    ]);
    expect(site.categoriesFor("www.ok.com")).toEqual(["x"]);
    expect(site.categoriesFor("")).toEqual([]);
  });

  it("orders categories by entry order and dedupes", () => {
    const site = new GeoSiteList([
      { category: "first", domains: [{ type: 2, value: "a.com" }, { type: 3, value: "b.a.com" }] },
      { category: "second", domains: [{ type: 2, value: "b.a.com" }] },
    ]);
    expect(site.categoriesFor("b.a.com")).toEqual(["first", "second"]);
  });
});
