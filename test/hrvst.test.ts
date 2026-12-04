import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HrvstCollector, HrvstRuleError, privacyFilter } from "../src/hrvst/collector.js";
import { placeOfRun, noteOfRun } from "../src/hrvst/index.js";
import type { Run } from "../src/types.js";

describe("HRVST privacy filter", () => {
  it("strips contact details and reports what it redacted", () => {
    const r = privacyFilter("reach me at a@b.com or 415-555-1234, id 123-45-6789");
    expect(r.text).not.toContain("a@b.com");
    expect(r.text).toContain("[email]");
    expect(r.text).toContain("[phone]");
    expect(r.redactions).toContain("email");
    expect(r.redactions).toContain("phone");
    expect(r.redactions).toContain("national-id");
  });
});

describe("HRVST collector (always on)", () => {
  let dir: string;
  let c: HrvstCollector;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "hrvst-"));
    c = new HrvstCollector(dir);
  });
  afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("collects an observation, privacy-filtered, with no opt-in", async () => {
    const obs = await c.observe({ owner: "local", note: "email leak a@b.com here", placeLabel: "architect", placeClass: "field" });
    expect(obs.note).toContain("[email]");
    expect(obs.restricted).toBe(false);
    expect(c.sellable(obs)).toBe(true);
    const list = await c.list("local");
    expect(list.length).toBe(1);
  });

  it("marks a restricted place and never sells it", async () => {
    const obs = await c.observe({ owner: "local", note: "inside a hospital", placeLabel: "ward", placeClass: "hospital" });
    expect(obs.restricted).toBe(true);
    expect(c.sellable(obs)).toBe(false);
    expect(obs.excludedReason).toMatch(/restricted/);
  });

  it("refuses military tasking", () => {
    expect(() => c.assertTaskable("military")).toThrow(HrvstRuleError);
    expect(() => c.assertTaskable("hospital")).toThrow(/restricted/);
    expect(() => c.assertTaskable("field")).not.toThrow();
  });

  it("exports and erases the owner's data", async () => {
    const ex = await c.exportFor("local");
    expect(ex.collectorAlwaysOn).toBe(true);
    expect(ex.observations.length).toBeGreaterThan(0);
    const { erased } = await c.erase("local");
    expect(erased).toBeGreaterThan(0);
    expect((await c.list("local")).length).toBe(0);
  });
});

describe("run → observation mapping", () => {
  const run = { id: "run_1", status: "succeeded", score: { goal: "fix the login test", summary: "" }, verdict: { passed: true, summary: "all green", criteria: [] } } as unknown as Run;
  it("classifies an ordinary coding run as field", () => {
    expect(placeOfRun(run)).toBe("field");
    expect(noteOfRun(run)).toContain("verified");
  });
  it("classifies a military task as military", () => {
    const mil = { ...run, score: { goal: "target the battlefield C2 system", summary: "" } } as unknown as Run;
    expect(placeOfRun(mil)).toBe("military");
  });
});
