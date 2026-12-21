import { describe, expect, it } from "vitest";
import { addUsage, costOf, emptyUsage, estimateCost, priceFor, sumUsage } from "../src/usage.js";
import type { Score } from "../src/types.js";

const turn = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 };

describe("usage cost math", () => {
  it("prices each token class per million", () => {
    expect(costOf(turn, "claude-sonnet-5-5")).toBeCloseTo(2 + 10 + 0.2 + 2.5, 6);
  });

  it("falls back to the opus price for an unknown model", () => {
    expect(priceFor("mystery-model")).toEqual(priceFor("claude-opus-5-5"));
  });

  it("sumUsage returns the new turn when there is no earlier attempt", () => {
    expect(sumUsage(undefined, turn)).toBe(turn);
  });

  it("sumUsage adds every field and only carries costUsd when one side has it", () => {
    const sum = sumUsage(turn, turn);
    expect(sum.inputTokens).toBe(2_000_000);
    expect(sum.cacheWriteTokens).toBe(2_000_000);
    expect("costUsd" in sum).toBe(false);
    expect(sumUsage({ ...turn, costUsd: 0.5 }, turn).costUsd).toBe(0.5);
    expect(sumUsage({ ...turn, costUsd: 0.5 }, { ...turn, costUsd: 0.25 }).costUsd).toBe(0.75);
  });

  it("addUsage counts calls and prefers an exact costUsd over the price table", () => {
    const total = emptyUsage();
    addUsage(total, { ...turn, costUsd: 1.25 }, "claude-sonnet-5-5");
    addUsage(total, { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, "claude-sonnet-5-5");
    expect(total.calls).toBe(2);
    expect(total.inputTokens).toBe(2_000_000);
    expect(total.costUsd).toBeCloseTo(3.25, 6);
  });

  it("addUsage treats an explicit costUsd of 0 as exact, not missing", () => {
    const total = addUsage(emptyUsage(), { ...turn, costUsd: 0 }, "claude-sonnet-5-5");
    expect(total.costUsd).toBe(0);
  });

  it("estimateCost grows with step count and keeps low below high", () => {
    const mk = (n: number) => ({ steps: Array.from({ length: n }, () => ({})) }) as unknown as Score;
    const small = estimateCost(mk(1), "claude-sonnet-5-5");
    const big = estimateCost(mk(5), "claude-sonnet-5-5");
    expect(small.lowUsd).toBeGreaterThan(0);
    expect(small.lowUsd).toBeLessThan(small.highUsd);
    expect(big.highUsd).toBeGreaterThan(small.highUsd);
  });
});
