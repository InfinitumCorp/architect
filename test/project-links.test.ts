import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../src/code-checkpoints.js";
import { CodebaseService } from "../src/code.js";
import { deleteDocs, listDocs, saveDocs } from "../src/docs.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { deleteNotepad, listNotepads, readNotepad, writeNotepad } from "../src/notepads.js";
import { listCommands } from "../src/project-commands.js";
import { loadRules } from "../src/project-rules.js";

// A cloned repository can carry symlinks; none of them may read or write outside the project.
let base: string;
let root: string;
let out: string;
beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "links-"));
  root = path.join(base, "project");
  out = path.join(base, "outside");
  await mkdir(path.join(root, ".architect"), { recursive: true });
  await mkdir(out);
});
afterEach(async () => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const link = async (from: string, to: string) => {
  await mkdir(path.dirname(path.join(root, from)), { recursive: true });
  await symlink(to, path.join(root, from));
};

describe.skipIf(process.platform === "win32")("symlinks in a project", () => {
  it("does not create a file through a dangling link, from the editor or the agent", async () => {
    await link("a.txt", path.join(out, "made.txt"));
    await link("dir", path.join(out, "missing"));
    const code = new CodebaseService(root);
    const workspace = new WorkspaceInstrument(root);
    for (const p of ["a.txt", "dir/b.txt"]) {
      await expect(code.write(p, "x")).rejects.toThrow("outside the project");
      await expect(workspace.resolve(p)).rejects.toThrow("outside the workspace");
    }
    expect(await readdir(out)).toEqual([]);
  });

  it("does not read, overwrite or create through a linked notepad", async () => {
    await writeFile(path.join(out, "secret.md"), "private");
    await link(".architect/notepads/spec.md", path.join(out, "secret.md"));
    await link(".architect/notepads/new.md", path.join(out, "made.md"));
    expect(await readNotepad(root, "spec")).toBeUndefined();
    await expect(writeNotepad(root, "spec", "x")).rejects.toThrow("is a link");
    await expect(writeNotepad(root, "new", "x")).rejects.toThrow("is a link");
    expect(await readdir(out)).toEqual(["secret.md"]);
    expect(await readFile(path.join(out, "secret.md"), "utf8")).toBe("private");
  });

  it("ignores a notepad folder that leads out of the project", async () => {
    await writeFile(path.join(out, "diary.md"), "private");
    await link(".architect/notepads", out);
    expect(await listNotepads(root)).toEqual([]);
    expect(await readNotepad(root, "diary")).toBeUndefined();
    expect(await deleteNotepad(root, "diary")).toBe(false);
    await expect(writeNotepad(root, "diary", "x")).rejects.toThrow("is a link");
    expect(await readFile(path.join(out, "diary.md"), "utf8")).toBe("private");
  });

  it("does not write docs.json through a link", async () => {
    const theirs = JSON.stringify({ docs: [{ name: "x", url: "https://example.com/", pages: [] }] });
    await writeFile(path.join(out, "other.json"), theirs);
    await link(".architect/docs.json", path.join(out, "other.json"));
    expect(await listDocs(root)).toEqual([]);
    expect(await deleteDocs(root, "x")).toBe(false);
    await expect(saveDocs(root, "y", { url: "https://example.com/y" })).rejects.toThrow("is a link");
    expect(await readFile(path.join(out, "other.json"), "utf8")).toBe(theirs);
  });

  it("does not save checkpoints, or read rules and commands, in linked folders", async () => {
    await writeFile(path.join(out, "notes.md"), "private notes");
    await writeFile(path.join(root, "a.txt"), "a");
    await link(".architect/checkpoints", out);
    await link(".cursor/rules", out);
    await link(".cursor/commands", out);
    await expect(new CheckpointStore(new CodebaseService(root)).save(["a.txt"])).rejects.toThrow("outside the project");
    expect(await loadRules(root)).toEqual([]);
    expect(await listCommands(root)).toEqual([]);
    expect(await readdir(out)).toEqual(["notes.md"]);
  });
});
