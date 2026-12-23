import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CheckpointStore, MAX_CHECKPOINT_FILES } from "../src/code-checkpoints.js";
import { CodebaseService } from "../src/code.js";

let root: string;
let store: CheckpointStore;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "checkpoints-"));
  store = new CheckpointStore(new CodebaseService(root, { brainFor: () => undefined as never }));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("CheckpointStore", () => {
  it("restores changed files and removes files that did not exist", async () => {
    await writeFile(path.join(root, "a.txt"), "one\n");
    const cp = await store.save(["a.txt", "new.txt", "a.txt"], "x".repeat(500));
    expect(cp.files.map((f) => f.path)).toEqual(["a.txt", "new.txt"]);
    expect(cp.label).toHaveLength(120);
    await writeFile(path.join(root, "a.txt"), "two\n");
    await writeFile(path.join(root, "new.txt"), "created later\n");
    const res = await store.restore(cp.id);
    expect(res).toEqual({ restored: ["a.txt"], removed: ["new.txt"] });
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("one\n");
    expect(existsSync(path.join(root, "new.txt"))).toBe(false);
  });

  it("rejects malformed or unknown ids without touching the filesystem", async () => {
    await expect(store.get("../../etc/passwd")).rejects.toThrow(/unknown checkpoint/);
    await expect(store.get("cp_000000000000")).rejects.toThrow(/unknown checkpoint/);
    await expect(store.restore("nope")).rejects.toThrow(/unknown checkpoint/);
  });

  it("refuses a checkpoint over the file cap", async () => {
    const many = Array.from({ length: MAX_CHECKPOINT_FILES + 1 }, (_, i) => `f${i}.txt`);
    await expect(store.save(many)).rejects.toThrow(/at most/);
  });

  it("lists newest first without contents and prunes beyond 50", async () => {
    const s = new CheckpointStore(new CodebaseService(await mkdtemp(path.join(tmpdir(), "checkpoints-prune-")), { brainFor: () => undefined as never }));
    const ids: string[] = [];
    for (let i = 0; i < 52; i++) await new Promise((r) => setTimeout(r, 3)), ids.push((await s.save([], `cp ${i}`)).id);
    const list = await s.list();
    expect(list).toHaveLength(50);
    expect(list[0].label).toBe("cp 51");
    expect(list[0]).not.toHaveProperty("files");
    expect(list.some((c) => c.id === ids[0])).toBe(false);
    const dir = path.join((s as unknown as { code: CodebaseService }).code.root, ".architect", "checkpoints");
    expect((await readdir(dir)).length).toBe(50);
    await rm((s as unknown as { code: CodebaseService }).code.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
});
