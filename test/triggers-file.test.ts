import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gate } from "../src/policy.js";
import { TriggerRouter } from "../src/triggers.js";
import type { Autonomy } from "../src/types.js";

// A typo in the rules must never leave a signal's run with more freedom than the owner wrote.

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "triggers-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const signal = { product: "shop", type: "low", payload: {}, receivedAt: "" };
const rule = { product: "shop", type: "*", goal: "Restock" };

const load = async (body: string) => {
  const file = path.join(dir, "architect.triggers.json");
  await writeFile(file, body);
  return TriggerRouter.fromFile(file);
};

describe("trigger rules file", () => {
  it("uses the rules in the file", async () => {
    const router = await load(JSON.stringify([{ ...rule, autonomy: "rehearsal" }]));
    expect(router.match(signal)).toMatchObject({ goal: "Restock", autonomy: "rehearsal" });
  });

  it("uses the built-in rules when there is no file", async () => {
    const router = await TriggerRouter.fromFile(path.join(dir, "missing.json"));
    expect(router.rules.map((r) => r.product)).toContain("spectre");
  });

  it("accepts the example file", async () => {
    await expect(TriggerRouter.fromFile("architect.triggers.example.json")).resolves.toBeInstanceOf(TriggerRouter);
  });

  it.each([
    ["a misspelled autonomy", JSON.stringify([{ ...rule, autonomy: "rehersal" }])],
    ["permissions that are not a list", JSON.stringify([{ ...rule, permissions: "http.read" }])],
    ["an unknown permission", JSON.stringify([{ ...rule, permissions: ["http.reed"] }])],
    ["a rule without a goal", JSON.stringify([{ product: "shop", type: "*" }])],
    ["an object instead of a list", JSON.stringify(rule)],
    ["broken JSON", "[{"],
    ["nothing", ""],
  ])("refuses a file with %s", async (_what, body) => {
    await expect(load(body)).rejects.toThrow("architect.triggers.json must be a JSON array of rules");
  });
});

describe("gate with an autonomy it does not know", () => {
  it.each(["write", "irreversible"] as const)("changes nothing (%s)", (risk) => {
    const decision = gate({
      autonomy: "rehersal" as Autonomy,
      risk,
      required: "browser",
      granted: ["browser", "standing.irreversible"],
    });
    expect(decision.kind).toBe("simulate");
  });
});
