import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { RunStore } from "../src/store.js";
import { canonicalJson, createReceipt, verifyReceipt } from "../src/receipts.js";
import type { Run } from "../src/types.js";

const at = "2026-12-02T10:00:00.000Z";

function sampleRun(): Run {
  return {
    id: "run_abc123",
    score: {
      id: "score_1",
      goal: "Publish the changelog",
      summary: "",
      inputs: {},
      permissions: ["workspace.write", "workspace.read"],
      steps: [{ id: "s1", title: "Write", instruction: "Write CHANGELOG.md", instruments: ["workspace"], checkpoint: false }],
      successCriteria: ["CHANGELOG.md exists"],
      createdAt: at,
    },
    autonomy: "autopilot",
    status: "succeeded",
    steps: [{ id: "s1", status: "done", attempts: 1 }],
    actions: [
      { id: "a1", stepId: "s1", instrument: "workspace", tool: "write_file", input: { path: "CHANGELOG.md" }, risk: "write", outcome: "executed", output: "wrote 12 bytes", at },
    ],
    evidence: [
      { id: "e1", stepId: "s1", kind: "text", label: "file", content: "# Changelog", at },
      { id: "e2", stepId: "s1", kind: "screenshot", label: "shot", path: "evidence/e2.png", at },
    ],
    verdict: { passed: true, criteria: [{ criterion: "CHANGELOG.md exists", met: true, evidence: "e1" }], summary: "done", at },
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, turns: 0 } as unknown as Run["usage"],
    createdAt: at,
    updatedAt: at,
  };
}

async function storeWith(run: Run) {
  const store = new RunStore(await mkdtemp(path.join(tmpdir(), "receipts-")));
  await store.save(run);
  await store.putFile(run.id, "evidence/e2.png", new Uint8Array([1, 2, 3]));
  return store;
}

describe("verified receipts", () => {
  it("canonical JSON ignores key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } })).toBe(canonicalJson({ a: { c: [3, { e: 0, f: 1 }], d: 2 }, b: 1 }));
  });

  it("issues a verified receipt that checks out against its run", async () => {
    const run = sampleRun();
    const store = await storeWith(run);
    const r = await createReceipt(run, { store, key: "" });
    expect(r.verified).toBe(true);
    expect(r.criteria).toEqual({ total: 1, met: 1 });
    expect(r.entries.map((e) => e.kind)).toEqual(["intent", "action:a1", "evidence:e1", "evidence:e2", "verdict"]);
    expect(r.root).toBe(r.entries.at(-1)!.link);
    expect(await verifyReceipt(r, run, { store, key: "" })).toEqual({ valid: true, problems: [] });
  });

  it("is deterministic apart from the issue time", async () => {
    const run = sampleRun();
    const a = await createReceipt(run, { key: "" });
    const b = await createReceipt(structuredClone(run), { key: "" });
    expect(a.root).toBe(b.root);
  });

  it("is not verified unless every criterion is met on a succeeded run", async () => {
    const failed = { ...sampleRun(), status: "failed" as const };
    expect((await createReceipt(failed, { key: "" })).verified).toBe(false);
    const unmet = sampleRun();
    unmet.verdict!.criteria[0]!.met = false;
    expect((await createReceipt(unmet, { key: "" })).verified).toBe(false);
    const none = sampleRun();
    none.verdict = { ...none.verdict!, criteria: [] };
    expect((await createReceipt(none, { key: "" })).verified).toBe(false);
  });

  it("detects a changed action, goal or evidence file", async () => {
    const run = sampleRun();
    const store = await storeWith(run);
    const r = await createReceipt(run, { store, key: "" });

    const edited = structuredClone(run);
    edited.actions[0]!.output = "wrote 13 bytes";
    expect((await verifyReceipt(r, edited, { store, key: "" })).problems).toContain("action:a1 differs from the run");

    const goal = structuredClone(run);
    goal.score.goal = "Something else";
    const g = await verifyReceipt(r, goal, { store, key: "" });
    expect(g.valid).toBe(false);
    expect(g.problems).toContain("intent differs from the run");

    await store.putFile(run.id, "evidence/e2.png", new Uint8Array([9]));
    expect((await verifyReceipt(r, run, { store, key: "" })).problems).toContain("evidence:e2 differs from the run");
  });

  it("detects a forged chain or verified flag", async () => {
    const run = sampleRun();
    const r = await createReceipt(run, { key: "" });
    const forged = structuredClone(r);
    forged.entries[1]!.digest = "f".repeat(64);
    expect((await verifyReceipt(forged, undefined, { key: "" })).problems).toContain("chain broken at action:a1");

    const unmet = structuredClone(run);
    unmet.verdict!.criteria[0]!.met = false;
    expect((await verifyReceipt(r, unmet, { key: "" })).problems).toContain("verified flag differs from the run's verdict");
  });

  it("signs with a key and rejects the wrong key", async () => {
    const run = sampleRun();
    const r = await createReceipt(run, { key: "secret-1", keyId: "k1" });
    expect(r.signature).toMatchObject({ alg: "HMAC-SHA256", keyId: "k1" });
    expect((await verifyReceipt(r, run, { key: "secret-1" })).valid).toBe(true);
    expect((await verifyReceipt(r, run, { key: "secret-2" })).problems).toContain("signature does not match");
    expect((await verifyReceipt(r, run, { key: "" })).problems).toContain("receipt is signed but no key was given to check it");
    const unsigned = await createReceipt(run, { key: "" });
    expect((await verifyReceipt(unsigned, run, { key: "secret-1" })).problems).toContain("receipt is not signed");
  });

  it("marks a missing evidence file", async () => {
    const run = sampleRun();
    const store = new RunStore(await mkdtemp(path.join(tmpdir(), "receipts-")));
    const r = await createReceipt(run, { store, key: "" });
    await store.putFile(run.id, "evidence/e2.png", new Uint8Array([1]));
    expect((await verifyReceipt(r, run, { store, key: "" })).problems).toContain("evidence:e2 differs from the run");
  });
});
