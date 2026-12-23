import { describe, expect, it } from "vitest";
import { encodeGeoIpList, encodeGeoSiteList, loadGeoIpList, loadGeoSiteList } from "../src/geo/dat.js";
import { geoNote, targetsOf } from "../src/geo/hook.js";

describe("targetsOf", () => {
  it("extracts hosts from URLs, host-ish keys and bare addresses, deduplicated", () => {
    const out = targetsOf({
      url: "https://Example.com/path?q=1",
      nested: [{ host: "api.test.org" }, "visit http://a.b.c:8080/x now", "1.2.3.4", "[::1]"],
      note: "https://example.com/other",
    });
    expect(out).toContain("example.com");
    expect(out).toContain("api.test.org");
    expect(out).toContain("a.b.c");
    expect(out).toContain("1.2.3.4");
    expect(out).toContain("[::1]");
    expect(out.filter((h) => h === "example.com")).toHaveLength(1);
  });

  it("ignores non-host strings, empties, and non-string values", () => {
    expect(targetsOf(null)).toEqual([]);
    expect(targetsOf({ host: "two words", n: 5, e: "  " })).toEqual([]);
    expect(targetsOf({ other: "example.com" })).toEqual([]);
  });
});

describe("geoNote", () => {
  const geoip = loadGeoIpList(
    encodeGeoIpList([{ country: "US", inverse: false, cidrs: [{ ip: Uint8Array.from([1, 2, 3, 0]), prefix: 24 }] }]),
  );
  const geosite = loadGeoSiteList(
    encodeGeoSiteList([{ category: "NEWS", domains: [{ type: 2, value: "example.com" }] }]),
  );

  it("returns undefined when there are no targets", () => {
    expect(geoNote({ a: 1 }, geoip, geosite)).toBeUndefined();
  });

  it("reports unavailable datasets", () => {
    expect(geoNote({ host: "example.com" })).toBe("geo example.com: dataset unavailable");
  });

  it("reports country for IPs and categories for domains", () => {
    expect(geoNote({ a: "1.2.3.4" }, geoip, geosite)).toBe("geo 1.2.3.4: country US");
    expect(geoNote({ a: "9.9.9.9" }, geoip, geosite)).toBe("geo 9.9.9.9: country unknown");
    expect(geoNote({ host: "example.com" }, geoip, geosite)).toMatch(/^geo example\.com: categories /);
    expect(geoNote({ host: "nope.invalid" }, geoip, geosite)).toBe("geo nope.invalid: categories none");
  });
});
