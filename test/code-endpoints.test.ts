import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import type { Brain, TurnResult } from "../src/brain.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { createArchitectServer } from "../src/server.js";
import { toolUse } from "./helpers.js";

/** A brain whose turn() always proposes a one-file rewrite via write_file + explain. */
const codeBrain: Brain = {
  model: "stub-strong",
  async compose() {
    return { draft: {} as never };
  },
  async turn(): Promise<TurnResult> {
    return {
      content: [
        toolUse("write_file", { path: "src/a.ts", content: "export const a = 42;\n" }),
        toolUse("explain", { note: "set a to 42" }),
      ],
      stop_reason: "tool_use",
    };
  },
};

describe("coding IDE HTTP endpoints", () => {
  let dir: string, server: Server, base: string;
  const call = (p: string, init: RequestInit = {}) =>
    fetch(`${base}${p}`, { ...init, headers: { authorization: "Bearer t", "content-type": "application/json" } });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "codeep-"));
    await writeFile(path.join(dir, "readme.md"), "# hi\n");
    const ws = new WorkspaceInstrument(dir);
    const architect = new Architect({ brain: codeBrain, instruments: [ws], dataDir: path.join(dir, "data") });
    server = createArchitectServer({ architect, token: "t", workspace: dir });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("writes and reads a file over HTTP (PUT then GET)", async () => {
    const put = await call("/v1/code/file", { method: "PUT", body: JSON.stringify({ path: "src/a.ts", content: "export const a = 1;\n" }) });
    expect(put.status).toBe(200);
    const got = (await (await call("/v1/code/file?path=src/a.ts")).json()) as { content: string };
    expect(got.content).toContain("export const a = 1;");
  });

  it("proposes an inline edit without writing, then applies it", async () => {
    const prop = (await (await call("/v1/code/edit", { method: "POST", body: JSON.stringify({ path: "src/a.ts", instruction: "set a to 42" }) })).json()) as { after: string; diff: string; note: string };
    expect(prop.after).toContain("42");
    expect(prop.note).toBe("set a to 42");
    // Not written yet.
    expect((await (await call("/v1/code/file?path=src/a.ts")).json() as { content: string }).content).toContain("= 1;");
    // Apply it.
    const applied = await call("/v1/code/apply", { method: "POST", body: JSON.stringify({ files: [{ path: "src/a.ts", content: prop.after }] }) });
    expect(applied.status).toBe(200);
    expect((await (await call("/v1/code/file?path=src/a.ts")).json() as { content: string }).content).toContain("42");
  });

  it("checkpoints every apply and restores it", async () => {
    await call("/v1/code/file", { method: "PUT", body: JSON.stringify({ path: "src/a.ts", content: "export const a = 1;\n" }) });
    const applied = (await (await call("/v1/code/apply", { method: "POST", body: JSON.stringify({ files: [{ path: "src/a.ts", content: "export const a = 7;\n" }] }) })).json()) as { checkpoint: string };
    expect(applied.checkpoint).toMatch(/^cp_/);
    const list = (await (await call("/v1/code/checkpoints")).json()) as { checkpoints: Array<{ id: string }> };
    expect(list.checkpoints[0]!.id).toBe(applied.checkpoint);
    const restored = await call("/v1/code/restore", { method: "POST", body: JSON.stringify({ checkpoint: applied.checkpoint }) });
    expect(restored.status).toBe(200);
    expect((await (await call("/v1/code/file?path=src/a.ts")).json() as { content: string }).content).toContain("= 1;");
    expect((await call("/v1/code/restore", { method: "POST", body: JSON.stringify({ checkpoint: "cp_000000000000" }) })).status).toBe(404);
  });

  it("applies an approved inline diff strictly, checkpoints it, and refuses a stale one", async () => {
    await call("/v1/code/file", { method: "PUT", body: JSON.stringify({ path: "src/p.ts", content: "const a = 1;\nconst b = 2;\n" }) });
    const diff = ["--- a/src/p.ts", "+++ b/src/p.ts", "@@ -1,2 +1,2 @@", " const a = 1;", "-const b = 2;", "+const b = 3;", ""].join("\n");
    const ok = await call("/v1/code/patch", { method: "POST", body: JSON.stringify({ diff }) });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { checkpoint: string }).checkpoint).toMatch(/^cp_/);
    const read = async () => ((await (await call("/v1/code/file?path=src/p.ts")).json()) as { content: string }).content;
    expect(await read()).toBe("const a = 1;\nconst b = 3;\n");
    const stale = await call("/v1/code/patch", { method: "POST", body: JSON.stringify({ diff }) });
    expect(stale.status).toBe(400);
    expect(await read()).toBe("const a = 1;\nconst b = 3;\n");
  });

  it("refuses an inline diff on an AI-ignored file however its path is spelled", async () => {
    await call("/v1/code/file", { method: "PUT", body: JSON.stringify({ path: ".architectignore", content: "secret.txt\n" }) });
    await call("/v1/code/file", { method: "PUT", body: JSON.stringify({ path: "secret.txt", content: "k = 1\n" }) });
    // ignore rules are cached for 5s; step the clock past any entry cached before the file existed
    const realNow = Date.now;
    Date.now = () => realNow() + 10_000;
    try {
    for (const spelled of ["secret.txt", "./secret.txt", "src/../secret.txt"]) {
      const diff = [`--- a/${spelled}`, `+++ b/${spelled}`, "@@ -1 +1 @@", "-k = 1", "+k = 2", ""].join("\n");
      const r = await call("/v1/code/patch", { method: "POST", body: JSON.stringify({ diff }) });
      expect(r.status, spelled).toBe(400);
    }
    } finally {
      Date.now = realNow;
    }
    expect(((await (await call("/v1/code/file?path=secret.txt")).json()) as { content: string }).content).toBe("k = 1\n");
    await call("/v1/code/file", { method: "PUT", body: JSON.stringify({ path: ".architectignore", content: "" }) });
  });

  it("searches the codebase for relevant passages", async () => {
    const r = (await (await call("/v1/code/codebase?q=readme%20hi")).json()) as { hits: Array<{ path: string; startLine: number }> };
    expect(r.hits[0]).toEqual(expect.objectContaining({ path: "readme.md", startLine: 1 }));
    expect(((await (await call("/v1/code/codebase?q=")).json()) as { hits: unknown[] }).hits).toEqual([]);
  });

  it("finds symbols in the project", async () => {
    const r = (await (await call("/v1/code/symbols?q=a")).json()) as { symbols: Array<{ name: string; path: string }> };
    expect(r.symbols).toContainEqual(expect.objectContaining({ name: "a", path: "src/a.ts" }));
  });

  it("refuses a path outside the project", async () => {
    const r = await call("/v1/code/file?path=../escape.txt");
    expect(r.status).toBe(400);
  });

  it("checks the AI action routes' input: commit message, terminal command, explain", async () => {
    const cm = await call("/v1/code/commit-message", { method: "POST", body: "{}" });
    expect(cm.status).toBe(200);
    expect(await cm.json()).toMatchObject({ git: false, empty: true, message: "" });
    expect((await call("/v1/code/terminal", { method: "POST", body: JSON.stringify({ request: " " }) })).status).toBe(400);
    expect((await call("/v1/code/explain", { method: "POST", body: "{}" })).status).toBe(400);
    expect((await call("/v1/code/debug", { method: "POST", body: JSON.stringify({ output: "" }) })).status).toBe(400);
  });
});
