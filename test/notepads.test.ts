import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import type { Brain } from "../src/brain.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { expandMentions, findFiles, MENTION_MARK } from "../src/mentions.js";
import {
  deleteNotepad,
  listNotepads,
  mentionedNotepads,
  NOTEPAD_MAX,
  NotepadError,
  readNotepad,
  writeNotepad,
} from "../src/notepads.js";
import { createArchitectServer } from "../src/server.js";

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "notepad-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("notepads", () => {
  it("creates, lists, reads, replaces and deletes notepads in .architect/notepads", async () => {
    expect(await listNotepads(dir)).toEqual([]);
    await writeNotepad(dir, "api-style", "Use zod for every request body.");
    await writeNotepad(dir, "Release_Checklist", "1. bump version");
    expect((await listNotepads(dir)).map((n) => n.name)).toEqual(["api-style", "Release_Checklist"]);
    expect(await readFile(path.join(dir, ".architect", "notepads", "api-style.md"), "utf8")).toBe("Use zod for every request body.");
    await writeNotepad(dir, "api-style", "Use zod.");
    expect(await readNotepad(dir, "api-style")).toBe("Use zod.");
    expect(await deleteNotepad(dir, "Release_Checklist")).toBe(true);
    expect(await deleteNotepad(dir, "Release_Checklist")).toBe(false);
    expect(await readNotepad(dir, "nope")).toBeUndefined();
  });

  it("refuses bad names, non-text and oversized content", async () => {
    for (const bad of ["", "../x", "a/b", "-x", "x".repeat(65), "a b"]) {
      await expect(writeNotepad(dir, bad, "x")).rejects.toBeInstanceOf(NotepadError);
    }
    await expect(writeNotepad(dir, "n", 42)).rejects.toMatchObject({ status: 400 });
    await expect(writeNotepad(dir, "n", "x".repeat(NOTEPAD_MAX + 1))).rejects.toMatchObject({ status: 413 });
  });

  it("is not listed as a project file", async () => {
    expect(await findFiles(dir, "api-style")).toEqual([]);
  });

  it("@notepad:name brings the note into a message", async () => {
    expect(mentionedNotepads("follow @notepad:api-style and @notepad:api-style, @notepad:x")).toEqual(["api-style", "x"]);
    const goal = await expandMentions("add an endpoint per @notepad:api-style and @notepad:missing", dir);
    const ctx = goal.split(MENTION_MARK)[1]!;
    expect(ctx).toContain('@notepad:api-style:\n"""\nUse zod.\n"""');
    expect(ctx).not.toContain("missing");
  });
});

describe("notepads over HTTP", () => {
  let server: Server, base: string;
  const call = (p: string, init: RequestInit = {}) =>
    fetch(`${base}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });
  const brain: Brain = { model: "stub", async compose() { return { draft: {} as never }; }, async turn() { return { content: [], stop_reason: "end_turn" }; } };

  beforeAll(async () => {
    const architect = new Architect({ brain, instruments: [new WorkspaceInstrument(dir)], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, token: "t", workspace: dir });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); });

  it("lists, writes, reads and deletes", async () => {
    expect((await call("/v1/code/notepads/spec", { method: "PUT", body: JSON.stringify({ content: "# Spec" }) })).status).toBe(200);
    const list = (await (await call("/v1/code/notepads")).json()) as { notepads: Array<{ name: string }> };
    expect(list.notepads.map((n) => n.name)).toContain("spec");
    expect(await (await call("/v1/code/notepads/spec")).json()).toEqual({ name: "spec", content: "# Spec" });
    expect((await call("/v1/code/notepads/spec", { method: "DELETE" })).status).toBe(200);
    expect((await call("/v1/code/notepads/spec")).status).toBe(404);
    expect((await call("/v1/code/notepads/bad%20name", { method: "PUT", body: JSON.stringify({ content: "x" }) })).status).toBe(400);
  });
});
