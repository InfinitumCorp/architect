import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import type { Brain, TurnRequest } from "../src/brain.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { USER_RULES_MAX, UserRulesError, UserRulesStore, userRulesPrompt, withUserRules } from "../src/user-rules.js";

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "user-rules-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const DRAFT = {
  summary: "Do it",
  permissions: ["workspace.read" as const],
  startUrl: null,
  steps: [{ title: "Do", instruction: "do", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["done"],
};

describe("user rules store", () => {
  it("keeps one text per owner, persists it, and clears it", async () => {
    const data = path.join(dir, "store");
    const s = new UserRulesStore(data);
    expect(await s.get("alice")).toBeUndefined();
    await s.set("alice", "  Answer in British English.\r\nPrefer pnpm.  ");
    await s.set("bob", "Keep replies short.");
    expect((await s.get("alice"))?.text).toBe("Answer in British English.\nPrefer pnpm.");
    // A fresh store reads the same silo.
    const again = new UserRulesStore(data);
    expect((await again.get("bob"))?.text).toBe("Keep replies short.");
    expect(await again.set("bob", "   ")).toBeUndefined(); // empty clears
    expect(await again.get("bob")).toBeUndefined();
    expect(await again.clear("alice")).toEqual({ cleared: true });
    expect(await again.clear("alice")).toEqual({ cleared: false });
  });

  it("refuses non-text, oversized text and secrets", async () => {
    const s = new UserRulesStore(path.join(dir, "bad"));
    await expect(s.set("a", 42)).rejects.toBeInstanceOf(UserRulesError);
    await expect(s.set("a", "x".repeat(USER_RULES_MAX + 1))).rejects.toThrow(/at most/);
    await expect(s.set("a", "use api_key: abcdef123456")).rejects.toThrow(/not secrets/);
    await expect(s.set("a", "token sk-ant-abcdefghijklmnopqrstuvwx")).rejects.toThrow(/not secrets/);
  });

  it("folds into prompts and goals only when set", () => {
    expect(userRulesPrompt(undefined)).toBe("");
    expect(userRulesPrompt("Be brief.")).toMatch(/^User rules .*\nBe brief\.\n\n$/s);
    expect(withUserRules("Fix the bug", "")).toBe("Fix the bug");
    expect(withUserRules("Fix the bug", "Be brief.")).toMatch(/^Fix the bug\n\nUser rules .*\nBe brief\.$/s);
  });
});

describe("user rules over HTTP", () => {
  let server: Server, base: string;
  const prompts: string[] = [];
  const turns: TurnRequest[] = [];
  const call = (p: string, init: RequestInit = {}) =>
    fetch(`${base}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });
  const brain: Brain = {
    model: "stub",
    async compose(_system, prompt) {
      prompts.push(prompt);
      return { draft: DRAFT };
    },
    async turn(req) {
      turns.push(req);
      return { content: [], stop_reason: "end_turn" };
    },
  };

  beforeAll(async () => {
    const ws = path.join(dir, "ws");
    await import("node:fs/promises").then((fs) => fs.mkdir(ws, { recursive: true }));
    await writeFile(path.join(ws, "a.ts"), "export const a = 1;\n");
    const architect = new Architect({ brain, instruments: [new WorkspaceInstrument(ws)], dataDir: path.join(dir, "data"), userRules: new UserRulesStore(path.join(dir, "data")) });
    server = createArchitectServer({ architect, token: "t", workspace: ws });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); });

  it("reads, replaces, refuses and clears the person's rules", async () => {
    expect(await (await call("/v1/user-rules")).json()).toEqual({ rules: null, max: USER_RULES_MAX });
    const put = await call("/v1/user-rules", { method: "PUT", body: JSON.stringify({ text: "Always write tests first." }) });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { rules: { owner: string; text: string } }).rules).toMatchObject({ owner: "local", text: "Always write tests first." });
    expect((await call("/v1/user-rules", { method: "PUT", body: JSON.stringify({ text: 7 }) })).status).toBe(400);
    expect((await call("/v1/user-rules", { method: "POST", body: "{}" })).status).toBe(405);
  });

  it("follows the person into agent runs", async () => {
    const res = await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "Rename a to b", autonomy: "rehearsal" }) });
    expect(res.status).toBeLessThan(300);
    expect(prompts.at(-1)).toContain("Rename a to b");
    expect(prompts.at(-1)).toContain("Always write tests first.");
  });

  it("follows the person into inline edits and the composer", async () => {
    turns.length = 0;
    await call("/v1/code/edit", { method: "POST", body: JSON.stringify({ path: "a.ts", instruction: "rename" }) });
    await call("/v1/code/compose", { method: "POST", body: JSON.stringify({ instruction: "rename", context: ["a.ts"] }) });
    // Only the IDE prompts (a background rehearsal run may be taking turns too).
    const users = turns.map((t) => JSON.stringify(t.messages[0])).filter((u) => u.includes("Instruction: rename") || u.includes("Task: rename"));
    expect(users.length).toBeGreaterThanOrEqual(2);
    for (const u of users) expect(u).toContain("Always write tests first.");
  });

  it("stops applying once cleared", async () => {
    expect(await (await call("/v1/user-rules", { method: "DELETE" })).json()).toEqual({ cleared: true });
    await call("/v1/runs", { method: "POST", body: JSON.stringify({ goal: "Rename c to d", autonomy: "rehearsal" }) });
    expect(prompts.at(-1)).toContain("Rename c to d");
    expect(prompts.at(-1)).not.toContain("Always write tests first.");
  });
});
