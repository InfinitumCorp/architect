import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { capPerOwner } from "../src/fs-safe.js";
import { HrvstCollector } from "../src/hrvst/collector.js";
import { UserRulesStore } from "../src/user-rules.js";

// A guest picks their own id, so a limit per owner is no limit on a caller who keeps changing it.

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "guest-cap-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const seed = async (data: string, silo: string, file: string, body: unknown) => {
  await mkdir(path.join(data, silo), { recursive: true });
  await writeFile(path.join(data, silo, file), JSON.stringify(body));
};

describe("guest storage caps", () => {
  it("counts every guest id against one shared limit and leaves real owners alone", () => {
    const list = [
      { owner: "alice", n: 1 },
      { owner: "guest:a", n: 2 },
      { owner: "guest:b", n: 3 },
      { owner: "alice", n: 4 },
      { owner: "guest:c", n: 5 },
    ];
    expect(capPerOwner(list, 2).map((x) => x.n)).toEqual([1, 3, 4, 5]);
  });

  it("does not let new guest ids push the operator's user rules out", async () => {
    const data = path.join(dir, "rules");
    const updatedAt = new Date().toISOString();
    const guests = Array.from({ length: 10_000 }, (_, i) => ({ owner: `guest:${i}`, text: "x", updatedAt }));
    await seed(data, "user-rules", "rules.json", { version: 1, rules: [{ owner: "local", text: "Keep it short.", updatedAt }, ...guests] });
    const store = new UserRulesStore(data);
    await store.set("guest:new", "hello");
    // The oldest guest made room, both in this process and on disk.
    expect(await store.get("guest:0")).toBeUndefined();
    const again = new UserRulesStore(data);
    expect((await again.get("local"))?.text).toBe("Keep it short.");
    expect((await again.get("guest:new"))?.text).toBe("hello");
    expect(await again.get("guest:0")).toBeUndefined();
  });

  it("does not let guest runs push other people's observations out", async () => {
    const data = path.join(dir, "hrvst");
    const guests = Array.from({ length: 20_000 }, (_, i) => ({ id: `obs_${i}`, owner: `guest:${i}`, note: "x" }));
    await seed(data, "hrvst", "observations.json", { version: 1, observations: [{ id: "obs_mine", owner: "local", note: "mine" }, ...guests] });
    const collector = new HrvstCollector(data);
    await collector.observe({ owner: "guest:new", note: "hello", placeLabel: "architect" });
    expect((await collector.list("local")).map((o) => o.id)).toEqual(["obs_mine"]);
    expect(await collector.list("guest:0")).toEqual([]);
    expect(await collector.list("guest:new")).toHaveLength(1);
  });
});
