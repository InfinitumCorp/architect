import { describe, expect, it } from "vitest";
import { parseIp } from "../src/geo/dat.js";

describe("parseIp", () => {
  it("parses IPv6 with an embedded dotted IPv4 tail", () => {
    const r = parseIp("64:ff9b::1.2.3.4")!;
    expect(r.family).toBe(6);
    expect(Array.from(r.bytes.slice(0, 2))).toEqual([0, 0x64]);
    expect(Array.from(r.bytes.slice(12))).toEqual([1, 2, 3, 4]);
  });
  it("ignores a zone id and still maps v4-mapped addresses to IPv4", () => {
    expect(Array.from(parseIp("fe80::1%eth0")!.bytes.slice(14))).toEqual([0, 1]);
    expect(parseIp("::ffff:1.2.3.4")).toEqual({ family: 4, bytes: Uint8Array.from([1, 2, 3, 4]) });
  });
  it("maps hex-form and expanded IPv4-mapped addresses to IPv4", () => {
    const want = { family: 4, bytes: Uint8Array.from([1, 2, 3, 4]) };
    expect(parseIp("::ffff:102:304")).toEqual(want);
    expect(parseIp("[::ffff:102:304]")).toEqual(want);
    expect(parseIp("0:0:0:0:0:ffff:1.2.3.4")).toEqual(want);
    expect(parseIp("::fffe:102:304")!.family).toBe(6);
  });
});
