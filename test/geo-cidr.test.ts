import { describe, expect, it } from "vitest";
import { cidrContains, parseIp } from "../src/geo/dat.js";

const b = (s: string) => parseIp(s)!.bytes;

describe("cidrContains", () => {
  it("matches on byte-aligned and sub-byte prefixes", () => {
    expect(cidrContains(b("10.1.2.3"), b("10.0.0.0"), 8)).toBe(true);
    expect(cidrContains(b("11.1.2.3"), b("10.0.0.0"), 8)).toBe(false);
    expect(cidrContains(b("192.168.1.130"), b("192.168.1.128"), 25)).toBe(true);
    expect(cidrContains(b("192.168.1.127"), b("192.168.1.128"), 25)).toBe(false);
    expect(cidrContains(b("1.2.3.4"), b("1.2.3.4"), 32)).toBe(true);
    expect(cidrContains(b("1.2.3.5"), b("1.2.3.4"), 32)).toBe(false);
  });
  it("treats /0 as match-all and rejects invalid prefixes", () => {
    expect(cidrContains(b("8.8.8.8"), b("0.0.0.0"), 0)).toBe(true);
    expect(cidrContains(b("8.8.8.8"), b("8.8.8.8"), 33)).toBe(false);
    expect(cidrContains(b("8.8.8.8"), b("8.8.8.8"), -1)).toBe(false);
  });
  it("never matches across address families", () => {
    expect(cidrContains(b("1.2.3.4"), b("2001:db8::"), 32)).toBe(false);
    expect(cidrContains(b("2001:db8::1"), b("2001:db8::"), 32)).toBe(true);
    expect(cidrContains(b("2001:db9::1"), b("2001:db8::"), 32)).toBe(false);
  });
});
