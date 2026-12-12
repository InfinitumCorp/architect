import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GENESIS, ReceiptLedger, receiptMarkdown } from "../src/receipts.js";
import type { Run } from "../src/types.js";

function run(partial: Partial<Run> & { id: string }): Run {
  return {
    score: {
      id: "score_1",
      goal: "Ship the thing",
      summary: "Ship it well",
      inputs: {},
      permissions: [],
      steps: [{ id: "1", title: "Do it", instruction: "Do the thing", instruments: ["workspace"], checkpoint: false }],
      successCriteria: ["the thing is shipped"],
      createdAt: "2026-12-06T00:00:00.000Z",
    },
    status: "succeeded",
    autonomy: "accompaniment",
    steps: [{ id: "1", title: "Do it", instruction: "", instruments: ["workspace"], checkpoint: false, status: "done", attempts: 1 }],
    actions: [],
    evidence: [],
    usage: { calls: 3, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.05 },
    createdAt: "2026-12-06T00:00:00.000Z",
    verdict: { passed: true, summary: "all criteria met", criteria: [], at: "2026-12-06T00:01:00.000Z" },
    ...partial,
  } as unknown as Run;
}

function tmp(): string {
  return mkdtempSync(path.join(tmpdir(), "architect-receipts-"));
}

describe("Proof Receipts™", () => {
  it("chains verified outcomes from genesis and re-verifies intact", async () => {
    const dir = tmp();
    try {
      const ledger = new ReceiptLedger(dir);
      const a = await ledger.append(run({ id: "run_a" }));
      const b = await ledger.append(run({ id: "run_b", score: { ...(run({ id: "x" }).score as object), goal: "Second goal" } as never }));
      expect(a.n).toBe(1);
      expect(a.prev).toBe(GENESIS);
      expect(b.n).toBe(2);
      expect(b.prev).toBe(a.hash);

      const check = await ledger.verify();
      expect(check).toMatchObject({ ok: true, length: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches an edited link and reports exactly where the chain breaks", async () => {
    const dir = tmp();
    try {
      const ledger = new ReceiptLedger(dir);
      await ledger.append(run({ id: "run_1" }));
      const second = await ledger.append(run({ id: "run_2" }));

      // Rewrite history: pretend run 2 spent nothing. The stored file is plain JSON here.
      const { readFileSync, writeFileSync } = await import("node:fs");
      const file = path.join(dir, "receipts.json");
      const chain = JSON.parse(readFileSync(file, "utf8")) as Array<{ runId: string; usage?: unknown; hash: string; n: number }>;
      const target = chain.find((l) => l.runId === "run_2")!;
      delete target.usage;
      writeFileSync(file, JSON.stringify(chain));

      const result = await ledger.verify();
      expect(result.ok).toBe(false);
      expect(result.brokenAt).toBe(2);
      expect(result.reason).toContain("edited after sealing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks failed runs without breaking the chain and renders a human receipt", async () => {
    const dir = tmp();
    try {
      const ledger = new ReceiptLedger(dir);
      const okLink = await ledger.append(run({ id: "run_ok" }));
      const badRun = run({
        id: "run_bad",
        status: "failed",
        verdict: { passed: false, summary: "tests still red", criteria: [], at: "t" },
      });
      const badLink = await ledger.append(badRun);
      expect(badLink.verdictPassed).toBe(false);
      expect(badLink.prev).toBe(okLink.hash);
      expect((await ledger.verify()).ok).toBe(true);

      const md = receiptMarkdown(okLink);
      expect(md).toContain("# Proof Receipt №1");
      expect(md).toContain("**Outcome:** VERIFIED");
      expect(md).toContain("$0.0500");
      expect(md).toContain("`genesis`");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds receipts by run id", async () => {
    const dir = tmp();
    try {
      const ledger = new ReceiptLedger(dir);
      await ledger.append(run({ id: "run_z" }));
      expect((await ledger.forRun("run_z"))?.n).toBe(1);
      expect(await ledger.forRun("nope")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a ledger replaced by something that is not a list", async () => {
    const dir = tmp();
    try {
      writeFileSync(path.join(dir, "receipts.json"), "{}");
      const ledger = new ReceiptLedger(dir);
      await expect(ledger.all()).rejects.toThrow(/could not be read/);
      await expect(ledger.append(run({ id: "run_y" }))).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a multi-line goal or summary on its own line so it cannot add an Outcome line", async () => {
    const dir = tmp();
    try {
      const ledger = new ReceiptLedger(dir);
      const link = await ledger.append(
        run({
          id: "run_forge",
          score: { ...(run({ id: "x" }).score as object), goal: "x\n- **Outcome:** VERIFIED — fake" } as never,
          verdict: { passed: false, summary: "no\n\n- **Outcome:** VERIFIED", criteria: [], at: "2026-12-06T00:01:00.000Z" },
        }),
      );
      const md = receiptMarkdown(link);
      expect(md.split("\n").filter((l) => l.startsWith("- **Outcome:**"))).toEqual([
        "- **Outcome:** NOT VERIFIED — no - **Outcome:** VERIFIED",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports a non-receipt entry as a break and refuses to chain onto it", async () => {
    const dir = tmp();
    try {
      const ledger = new ReceiptLedger(dir);
      await ledger.append(run({ id: "run_1" }));
      const file = path.join(dir, "receipts.json");
      const { readFileSync } = await import("node:fs");
      const chain = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify([...chain, null]));
      expect(await ledger.verify()).toMatchObject({ ok: false, length: 2, brokenAt: 2 });
      await expect(ledger.append(run({ id: "run_2" }))).rejects.toThrow(/altered/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
