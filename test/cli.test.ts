import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tsx = path.resolve("node_modules/tsx/dist/cli.mjs");
// Prefer the built CLI (fast start); fall back to tsx on the source.
const built = path.resolve("dist/cli.js");
const entry = existsSync(built) ? [built] : [tsx, path.resolve("src/cli.ts")];

function run(...args: string[]) {
  const cwd = mkdtempSync(path.join(tmpdir(), "architect-cli-"));
  try {
    const r = spawnSync(process.execPath, [...entry, ...args], { cwd, encoding: "utf8", input: "", timeout: 50_000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("cli error paths", () => {
  it("compose without a goal fails fast", () => {
    const r = run("compose");
    expect(r.code).toBe(1);
    expect(r.out).toContain("give a goal");
  });
  it("show without a run id fails", () => {
    const r = run("show");
    expect(r.code).toBe(1);
    expect(r.out).toContain("missing runId");
  });
  it("rejects a non-positive budget", () => {
    const r = run("run", "--budget", "0", "x");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--budget must be a positive number");
  });
  it("rejects a non-numeric --every", () => {
    const r = run("schedule", "add", "x", "--score", "y", "--every", "abc");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--every must be a number");
  });
  it("rejects an input without =", () => {
    const r = run("run", "-i", "bad", "goal");
    expect(r.code).toBe(1);
    expect(r.out).toContain("key=value");
  });
  it("openclaw rejects a non-http --server", () => {
    const r = run("openclaw", "--server", "not a url");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--server must be an http(s) URL");
  });
  it("serve rejects an invalid --port", () => {
    const r = run("serve", "--port", "abc");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--port must be a whole number");
  });
  it("scan rejects a missing directory", () => {
    const r = run("scan", "./definitely-not-here");
    expect(r.code).toBe(1);
    expect(r.out).toContain("not a directory");
  });
  it("scan rejects an unknown --only id", () => {
    const r = run("scan", ".", "--only", "bogus");
    expect(r.code).toBe(1);
    expect(r.out).toContain("unknown check id bogus");
  });
  it("rejects a non-positive --budget", () => {
    const r = run("run", "--budget=-3", "goal");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--budget must be a positive number");
  });
}, 120_000);
