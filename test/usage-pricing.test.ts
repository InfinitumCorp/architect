import { describe, expect, it } from "vitest";
import { costOf, priceFor } from "../src/usage.js";

describe("priceFor", () => {
  it("prices exact ids", () => {
    expect(priceFor("claude-haiku-5-5")).toEqual([0.1, 0.5, 0.01, 0.125]);
  });

  it("finds the known model inside a decorated id instead of billing it at the default rate", () => {
    const sonnet = priceFor("claude-sonnet-5-5");
    expect(priceFor("anthropic/claude-sonnet-5-5")).toEqual(sonnet);
    expect(priceFor("claude-sonnet-5-5-20261001")).toEqual(sonnet);
    expect(priceFor("claude-sonnet-5-5[1m]")).toEqual(sonnet);
    expect(priceFor("us.anthropic.claude-sonnet-5-5-v1:0")).toEqual(sonnet);
    expect(priceFor("CLAUDE-HAIKU-5-5")).toEqual(priceFor("claude-haiku-5-5"));
  });

  it("does not match a different version that merely starts the same way", () => {
    expect(priceFor("claude-haiku-5-50")).toEqual(priceFor("claude-opus-5-5"));
    expect(priceFor("xclaude-haiku-5-5")).toEqual(priceFor("claude-opus-5-5"));
  });

  it("keeps the default for unknown models", () => {
    expect(priceFor("some-open-model")).toEqual(priceFor("claude-opus-5-5"));
    expect(costOf({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, "anthropic/claude-haiku-5-5")).toBeCloseTo(0.1);
  });
});
