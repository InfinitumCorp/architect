import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BotStore } from "../src/bots.js";

describe("BotStore", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "bot-")); });
  afterEach(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("creates a bot with a role and job, defaulting autonomy", async () => {
    const s = new BotStore(dir);
    const bot = await s.create({ owner: "will", name: "Expense assistant", role: "operator", roleDescription: "Review receipts" });
    expect(bot.name).toBe("Expense assistant");
    expect(bot.role).toBe("operator");
    expect(bot.roleDescription).toBe("Review receipts");
    expect(bot.autonomy).toBe("accompaniment");
    expect(bot.pinned).toBe(false);
    expect(bot.hidden).toBe(false);
    await expect(s.create({ owner: "will", name: "", role: "operator" })).rejects.toThrow(/name/);
    await expect(s.create({ owner: "will", name: "x", role: "" })).rejects.toThrow(/role/);
  });

  it("updates editable fields and leaves others alone", async () => {
    const s = new BotStore(dir);
    const bot = await s.create({ owner: "will", name: "Writer bot", role: "writer" });
    const upd = await s.update("will", bot.id, { roleDescription: "Draft release notes", model: "claude-opus-5-5", autonomy: "autopilot" });
    expect(upd.roleDescription).toBe("Draft release notes");
    expect(upd.model).toBe("claude-opus-5-5");
    expect(upd.autonomy).toBe("autopilot");
    expect(upd.name).toBe("Writer bot");
    await expect(s.update("ada", bot.id, { name: "x" })).rejects.toThrow(/no such bot/);
  });

  it("pins to the top, hides from the list, copies with a fresh id", async () => {
    const s = new BotStore(dir);
    const a = await s.create({ owner: "will", name: "A", role: "researcher" });
    const b = await s.create({ owner: "will", name: "B", role: "coder" });
    await s.update("will", a.id, { pinned: true });
    expect((await s.list("will")).map((x) => x.name)).toEqual(["A", "B"]); // pinned first
    await s.update("will", b.id, { hidden: true });
    expect((await s.list("will")).map((x) => x.name)).toEqual(["A"]);
    expect((await s.list("will", true)).length).toBe(2); // includeHidden
    const copy = await s.copy("will", a.id);
    expect(copy.id).not.toBe(a.id);
    expect(copy.name).toBe("A copy");
    expect(copy.pinned).toBe(false);
  });

  it("scopes to the owner and persists across instances", async () => {
    const s = new BotStore(dir);
    const bot = await s.create({ owner: "will", name: "Keep", role: "support" });
    expect(await s.list("ada")).toEqual([]);
    expect((await s.remove("ada", bot.id)).removed).toBe(false);
    expect((await new BotStore(dir).get("will", bot.id))?.name).toBe("Keep");
    expect((await s.remove("will", bot.id)).removed).toBe(true);
  });
});
