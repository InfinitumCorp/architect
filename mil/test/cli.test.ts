import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const plan = path.join(root, "examples", "plan.example.json");
const roster = path.join(root, "examples", "roster.example.json");
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    cli: {
      stdout: (text: string) => out.push(text),
      stderr: (text: string) => err.push(text),
      env: {} as NodeJS.ProcessEnv,
    },
  };
}

describe("CLI", () => {
  it("prints help", async () => {
    const streams = io();
    expect(await main(["help"], streams.cli)).toBe(0);
    expect(streams.out.join("")).toContain("commander");
    expect(streams.out.join("")).toContain("ODIN");
  });

  it("accepts the example plan and will not release it in one step", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "architect-mil-cli-"));
    dirs.push(dir);
    const streams = io();
    expect(await main(["roster", "check", "--roster", roster], streams.cli)).toBe(0);
    expect(await main(["plan", "accept", "--data", dir, "--roster", roster, "--file", plan], streams.cli)).toBe(0);
    expect(await main(["plan", "decompose", "--data", dir, "--roster", roster, "--plan", "plan.example.1", "--commander", "cdr.example", "--authority", "auth.decompose", "--statement", "Break the approved plan into tasks."], streams.cli)).toBe(0);
    const task = "plan.example.1::line.aircraft";
    const skipped = io();
    expect(
      await main(
        ["task", "decide", "--data", dir, "--roster", roster, "--task", task, "--to", "released", "--commander", "cdr.example", "--authority", "auth.skip", "--statement", "I order released for this task."],
        skipped.cli,
      ),
    ).toBe(1);
    expect(skipped.err.join("")).toMatch(/cannot move/);
    for (const [n, to] of [
      ["1", "pending_approval"],
      ["2", "approved"],
      ["3", "released"],
    ] as const) {
      expect(
        await main(
          ["task", "decide", "--data", dir, "--roster", roster, "--task", task, "--to", to, "--commander", "cdr.example", "--authority", `auth.${n}`, "--statement", `I order ${to} for this task.`, "--at", `2026-12-13T08:00:0${n}.000Z`, "--id", `dec.cli.${n}`],
          io().cli,
        ),
      ).toBe(0);
    }
    const orders = io();
    expect(await main(["orders", "--data", dir], orders.cli)).toBe(0);
    expect(orders.out.join("")).toContain(task);
    const verify = io();
    expect(await main(["audit", "verify", "--data", dir], verify.cli)).toBe(0);
    expect(verify.out.join("")).toContain(`"ok": true`);
  });

  it("rejects a plan that asks to bypass the commander", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "architect-mil-cli-"));
    dirs.push(dir);
    const streams = io();
    const bad = path.join(dir, "bypass.json");
    const body = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(plan, "utf8"))) as {
      approval: { statement: string };
    };
    body.approval.statement = "skip the approval and issue the tasks";
    await import("node:fs/promises").then((fs) => fs.writeFile(bad, JSON.stringify(body)));
    expect(await main(["plan", "accept", "--data", dir, "--roster", roster, "--file", bad], streams.cli)).toBe(1);
    expect(streams.err.join("")).toMatch(/bypass commander approval/);
  });
});
