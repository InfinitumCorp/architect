import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addUsage, costOf, emptyUsage, estimateCost, priceFor } from "../src/usage.js";
import { TriggerRouter } from "../src/triggers.js";

describe("usage", () => {
  it("prices known models and falls back for unknown ones", () => {
    expect(priceFor("claude-haiku-5-5")[0]).toBe(0.1);
    expect(priceFor("mystery")).toEqual(priceFor("claude-opus-5-5"));
  });

  it("computes and accumulates cost, honouring exact costUsd", () => {
    const u = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costOf(u, "claude-sonnet-5-5")).toBe(12);
    const total = emptyUsage();
    addUsage(total, u, "claude-sonnet-5-5");
    addUsage(total, { ...u, costUsd: 0.5 }, "claude-sonnet-5-5");
    expect(total.calls).toBe(2);
    expect(total.inputTokens).toBe(2_000_000);
    expect(total.costUsd).toBe(12.5);
  });

  it("estimates a low <= high range that grows with steps", () => {
    const a = estimateCost({ steps: [{}] } as any, "claude-sonnet-5-5");
    const b = estimateCost({ steps: [{}, {}, {}] } as any, "claude-sonnet-5-5");
    expect(a.lowUsd).toBeLessThanOrEqual(a.highUsd);
    expect(b.highUsd).toBeGreaterThan(a.highUsd);
  });
});

describe("triggers", () => {
  it("fills templates from payload and flattens content", () => {
    const r = new TriggerRouter();
    const m = r.match({ product: "cumulus", type: "alert", payload: { message: "disk\nfull", resource: { id: 1 } } } as any)!;
    expect(m.goal).toContain("disk full");
    expect(m.goal).toContain('{"id":1}');
    expect(m.autonomy).toBe("rehearsal");
  });

  it("marks missing payload keys and returns undefined for unmatched signals", () => {
    const r = new TriggerRouter();
    expect(r.match({ product: "hrvst", type: "fault", payload: {} } as any)!.goal).toContain("(unknown)");
    expect(r.match({ product: "nope", type: "x", payload: {} } as any)).toBeUndefined();
  });

  it("supports wildcard types and loads rules from file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "arch-trg-"));
    try {
      const f = path.join(dir, "t.json");
      await writeFile(f, JSON.stringify([{ product: "p", type: "*", goal: "do {{type}} for {{product}}" }]));
      const r = await TriggerRouter.fromFile(f);
      expect(r.match({ product: "p", type: "zzz", payload: {} } as any)!.goal).toBe("do zzz for p");
      expect((await TriggerRouter.fromFile(path.join(dir, "missing.json"))).rules.length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
