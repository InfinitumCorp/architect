import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountDeletionNotice, DELETE_CONFIRMATION, DELETION_CONTACT } from "../src/account.js";
import { ActivityLog } from "../src/activity.js";
import { AgentSkillStore } from "../src/agent-skills.js";
import { Architect } from "../src/architect.js";
import type { Brain } from "../src/brain.js";
import { HrvstCollector } from "../src/hrvst/index.js";
import { MemoryStore } from "../src/memory.js";
import { RoutineStore } from "../src/routines.js";
import { createArchitectServer } from "../src/server.js";
import { UserRulesStore } from "../src/user-rules.js";

let dir: string;
let server: Server;
let base: string;
let memory: MemoryStore;
let skills: AgentSkillStore;
const call = (p: string, init: RequestInit = {}) =>
  fetch(`${base}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "account-"));
  const brain: Brain = { model: "stub", async compose() { throw new Error("unused"); }, async turn() { return { content: [], stop_reason: "end_turn" }; } };
  memory = new MemoryStore(dir);
  skills = new AgentSkillStore(dir);
  const architect = new Architect({
    brain, instruments: [], dataDir: dir,
    memory, skills, routines: new RoutineStore(dir), activity: new ActivityLog(dir),
    userRules: new UserRulesStore(dir), hrvst: new HrvstCollector(dir),
  });
  server = createArchitectServer({ architect, token: "t", workspace: dir });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("account deletion", () => {
  it("refuses without the confirmation word, and with the wrong method", async () => {
    expect((await call("/v1/account/delete", { method: "POST", body: "{}" })).status).toBe(400);
    expect((await call("/v1/account/delete", { method: "POST", body: JSON.stringify({ confirm: "yes" }) })).status).toBe(400);
    expect((await call("/v1/account/delete")).status).toBe(405);
  });

  it("erases what the server holds for the person and says how to finish at Cumulus ID", async () => {
    await memory.remember({ owner: "local", scope: "user", text: "likes tabs" });
    await skills.save({ owner: "local", name: "ship", body: "run the tests" });
    const res = await call("/v1/account/delete", { method: "POST", body: JSON.stringify({ confirm: DELETE_CONFIRMATION }) });
    expect(res.status).toBe(200);
    const d = (await res.json()) as ReturnType<typeof accountDeletionNotice>;
    expect(d.deleted).toBe(true);
    expect(d.erased.memory).toBe(1);
    expect(d.erased.skills).toBe(1);
    expect(d.kept).toEqual(["run records"]);
    expect(d.cumulusId).toEqual({ status: "request-needed", contact: DELETION_CONTACT, page: "/account/delete" });
    expect((await memory.view("local")).shared).toEqual([]);
    expect(await skills.list("local")).toEqual([]);
  });

  it("is idempotent", async () => {
    const d = (await (await call("/v1/account/delete", { method: "POST", body: JSON.stringify({ confirm: "DELETE" }) })).json()) as ReturnType<typeof accountDeletionNotice>;
    expect(d.erased).toEqual({ memory: 0, skills: 0, routines: 0, rules: false, observations: 0, activity: 0 });
  });

  it("serves the public deletion page without a token", async () => {
    const r = await fetch(`${base}/account/delete`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Delete your account");
  });
});
