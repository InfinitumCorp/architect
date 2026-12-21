import { describe, it, expect } from "vitest";
import { Mapping } from "../src/skydive/mapping.js";
import { fastNameOk, fastField } from "../src/skydive/fieldGuard.js";

describe("Mapping", () => {
  it("maps pixel centres to points with a display origin and scale", () => {
    const m = new Mapping(200, 100, 10, -20, 200, 100);
    expect(m.toGlobal(0, 0)).toEqual([10.5, -19.5]);
    expect(m.toGlobal(199, 99)).toEqual([209.5, 79.5]);
  });

  it("clamps out-of-range pixels to the display", () => {
    const m = new Mapping(100, 100, 0, 0, 100, 100);
    expect(m.toGlobal(-50, 500)).toEqual(m.toGlobal(0, 99));
  });

  it("rejects NaN coordinates, bad dimensions and non-finite origins", () => {
    const m = new Mapping(100, 100, 0, 0, 100, 100);
    expect(() => m.toGlobal(NaN, 1)).toThrow(RangeError);
    expect(() => new Mapping(0, 100, 0, 0, 100, 100)).toThrow(/shotW/);
    expect(() => new Mapping(100, 100, 0, 0, 100, -1)).toThrow(/heightPt/);
    expect(() => new Mapping(100, 100, Infinity, 0, 100, 100)).toThrow(/origin/);
  });

  it("toShot returns null off-display and clamps the far edge", () => {
    const m = new Mapping(200, 100, 10, 10, 100, 50);
    expect(m.toShot(9, 20)).toBeNull();
    expect(m.toShot(110, 20)).toBeNull();
    expect(m.toShot(10, 10)).toEqual([0, 0]);
    expect(m.toShot(60, 35)).toEqual([100, 50]);
    expect(m.toShot(109.9999999999, 59.9999999999)).toEqual([199, 99]);
  });

  it("scaleDelta scales by points per pixel and rejects non-finite input", () => {
    const m = new Mapping(200, 100, 0, 0, 100, 50);
    expect(m.scaleDelta(10, -20)).toEqual([5, -10]);
    expect(() => m.scaleDelta(Infinity, 0)).toThrow(RangeError);
  });

  it("forFrame defaults to an identity display", () => {
    const m = Mapping.forFrame({ width: 40, height: 20 });
    expect(m.toGlobal(0, 0)).toEqual([0.5, 0.5]);
    const d = Mapping.forFrame({ width: 200, height: 100, display: { displayId: 3, x: 5, y: 5, widthPt: 100, heightPt: 50, scale: 2 } });
    expect(d.displayId).toBe(3);
    expect(d.toGlobal(0, 0)).toEqual([5.3, 5.3]);
  });
});

describe("fastNameOk", () => {
  it("accepts ordinary field names", () => {
    expect(fastNameOk("Search")).toBe(true);
    expect(fastNameOk("Subject")).toBe(true);
  });

  it("rejects sensitive, risky, numeric and too-short names", () => {
    expect(fastNameOk("Password")).toBe(false);
    expect(fastNameOk("Card number")).toBe(false);
    expect(fastNameOk("Send to")).toBe(false);
    expect(fastNameOk("Field 2")).toBe(false);
    expect(fastNameOk("a")).toBe(false);
    expect(fastNameOk("")).toBe(false);
  });

  it("rejects sensitive names in other scripts and mixed Latin/Cyrillic", () => {
    expect(fastNameOk("пароль")).toBe(false);
    expect(fastNameOk("密码")).toBe(false);
    expect(fastNameOk("Sеarch")).toBe(false); // Cyrillic е inside Latin
  });

  it("rejects unknown scripts (fails closed)", () => {
    expect(fastNameOk("αβγδ")).toBe(false);
  });
});

describe("fastField", () => {
  it("rejects non-objects and non-text roles", () => {
    expect(fastField(null)).toBe(false);
    expect(fastField("x")).toBe(false);
    expect(fastField({ role: "AXButton", title: "Search" })).toBe(false);
  });

  it("rejects secure subroles", () => {
    expect(fastField({ role: "AXTextField", subrole: "AXSecureTextField", title: "Search" })).toBe(false);
  });
});
