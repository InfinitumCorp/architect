import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectionStore, withConnections } from "../src/connections.js";

describe("ConnectionStore", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "con-")); });
  afterEach(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("creates connections with a kind and target, scoped per owner", async () => {
    const s = new ConnectionStore(dir);
    const c = await s.create({ owner: "will", name: "Issue tracker", kind: "app", target: "linear" });
    expect(c.name).toBe("Issue tracker");
    expect(c.kind).toBe("app");
    expect(c.target).toBe("linear");
    await expect(s.create({ owner: "will", name: "", target: "x" })).rejects.toThrow(/name/);
    await expect(s.create({ owner: "will", name: "x", target: "" })).rejects.toThrow(/target/);
    expect(await s.list("ada")).toEqual([]);
  });

  it("refuses anything that looks like a secret", async () => {
    const s = new ConnectionStore(dir);
    await expect(s.create({ owner: "will", name: "API token", target: "x" })).rejects.toThrow(/no secrets/);
    await expect(s.create({ owner: "will", name: "ok", target: "x", note: "password is hunter2" })).rejects.toThrow(/no secrets/);
  });

  it("summarises for a run and withConnections folds them in", async () => {
    const s = new ConnectionStore(dir);
    await s.create({ owner: "will", name: "Docs", kind: "mcp", target: "http://localhost:9", note: "read-only" });
    const summary = await s.summaryFor("will");
    expect(summary[0]).toContain("Docs (mcp: http://localhost:9) — read-only");
    expect(withConnections("Do it", [])).toBe("Do it");
    const folded = withConnections("Do it", summary);
    expect(folded).toContain("Tools and connections available to you");
    expect(folded).toContain("- Docs (mcp:");
  });

  it("removes owner-scoped and persists across instances", async () => {
    const s = new ConnectionStore(dir);
    const c = await s.create({ owner: "will", name: "Keep", target: "t" });
    expect((await s.remove("ada", c.id)).removed).toBe(false);
    expect((await new ConnectionStore(dir).list("will")).length).toBe(1);
    expect((await s.remove("will", c.id)).removed).toBe(true);
  });
});
