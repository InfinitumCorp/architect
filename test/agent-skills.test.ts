import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSkillStore, expandSkill, leadingSlug, slugify } from "../src/agent-skills.js";

describe("AgentSkillStore", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "skl-")); });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("slugifies names and refuses built-in command names", async () => {
    expect(slugify("Daily Standup!")).toBe("daily-standup");
    const s = new AgentSkillStore(dir);
    await expect(s.save({ owner: "will", name: "/plan", body: "x" })).rejects.toThrow(/built-in/);
    await expect(s.save({ owner: "will", name: "   ", body: "x" })).rejects.toThrow(/needs a name/);
    await expect(s.save({ owner: "will", name: "standup", body: "  " })).rejects.toThrow(/instructions/);
  });

  it("saves, replaces by name, lists newest first, and scopes per owner", async () => {
    const s = new AgentSkillStore(dir);
    await s.save({ owner: "will", name: "Standup", body: "summarise the repo" });
    await s.save({ owner: "will", name: "triage", body: "triage the issue" });
    // Same name replaces, does not duplicate.
    const again = await s.save({ owner: "will", name: "standup", title: "Daily", body: "summarise and draft a note" });
    const list = await s.list("will");
    expect(list.length).toBe(2);
    expect(list.map((x) => x.name)).toEqual(["triage", "standup"]);
    expect((await s.get("will", "standup"))?.body).toBe("summarise and draft a note");
    expect((await s.get("will", "standup"))?.title).toBe("Daily");
    expect(again.id).toBeTruthy();
    // Another owner has none of these.
    expect(await s.list("ada")).toEqual([]);
    // Remove is owner-scoped.
    expect((await s.remove("ada", list[0].id)).removed).toBe(false);
    expect((await s.remove("will", list[0].id)).removed).toBe(true);
    expect((await s.list("will")).length).toBe(1);
  });

  it("expands a slash command into the skill body plus any trailing text", async () => {
    const s = new AgentSkillStore(dir);
    const skill = await s.save({ owner: "will", name: "standup", body: "Summarise the repo since yesterday" });
    expect(leadingSlug("/standup also mention the release")).toBe("standup");
    expect(leadingSlug("no command here")).toBeNull();
    expect(expandSkill("/standup", skill)).toBe("Summarise the repo since yesterday");
    expect(expandSkill("/standup also mention the release", skill)).toBe(
      "Summarise the repo since yesterday\n\nalso mention the release",
    );
    // A non-matching command is left untouched.
    expect(expandSkill("/other do a thing", skill)).toBe("/other do a thing");
    // Leading space: the skill was found by leadingSlug, so it must expand too.
    expect(leadingSlug("  /standup x")).toBe("standup");
    expect(expandSkill("  /standup x", skill)).toBe("Summarise the repo since yesterday\n\nx");
  });

  it("persists across instances", async () => {
    await new AgentSkillStore(dir).save({ owner: "will", name: "standup", body: "do it" });
    expect((await new AgentSkillStore(dir).get("will", "standup"))?.body).toBe("do it");
  });
});
