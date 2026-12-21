import { describe, expect, it } from "vitest";
import { TriggerRouter, signalFrom } from "../src/triggers.js";

const sig = (payload: Record<string, unknown>, type = "low") => ({ product: "shop", type, payload, receivedAt: "" });

describe("trigger goal templates", () => {
  const router = (goal: string, type = "low") => new TriggerRouter([{ product: "shop", type, goal }]);

  it("fills product, type and payload keys, tolerating inner spaces", () => {
    expect(router("{{product}}/{{ type }}: {{payload.sku}}").match(sig({ sku: "A1" }))?.goal).toBe("shop/low: A1");
  });

  it("marks a missing payload key as unknown and leaves other placeholders alone", () => {
    expect(router("{{payload.nope}} {{other}}").match(sig({}))?.goal).toBe("(unknown) {{other}}");
  });

  it("flattens whitespace and objects so signal data cannot add structure", () => {
    const goal = router("{{payload.a}}|{{payload.b}}").match(sig({ a: "x\n\n  y", b: { k: "v\nw" } }))?.goal;
    expect(goal).toBe('x y|{"k":"v\\nw"}');
    expect(goal).not.toContain("\n");
  });

  it("caps a long value at 500 characters", () => {
    const goal = router("{{payload.a}}").match(sig({ a: "z".repeat(900) }))?.goal;
    expect(goal).toHaveLength(500);
  });
});

describe("trigger matching", () => {
  it("returns undefined for another product or type, and the first matching rule wins", () => {
    const r = new TriggerRouter([
      { product: "shop", type: "low", goal: "first" },
      { product: "shop", type: "*", goal: "any" },
    ]);
    expect(r.match(sig({}))?.goal).toBe("first");
    expect(r.match(sig({}, "other"))?.goal).toBe("any");
    expect(r.match({ ...sig({}), product: "x" })).toBeUndefined();
  });
});

describe("signalFrom", () => {
  it("defaults the type and drops payloads that are not plain objects", () => {
    expect(signalFrom("shop", {})).toMatchObject({ product: "shop", type: "event", payload: {} });
    expect(signalFrom("shop", { type: "low", payload: [1] }).payload).toEqual({});
    expect(signalFrom("shop", { payload: null }).payload).toEqual({});
    expect(signalFrom("shop", { payload: { a: 1 } }).payload).toEqual({ a: 1 });
  });
});
