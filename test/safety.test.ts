import { mkdtemp, mkdir, readFile, symlink, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HttpInstrument, isBlockedAddress } from "../src/instruments/http.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import type { ToolContext } from "../src/instruments/types.js";

const ctx = { runId: "r", stepId: "s", runDir: ".", putFile: async () => {}, addEvidence: () => ({}) } as unknown as ToolContext;

describe("public HTTP", () => {
  it("treats loopback, private, and link-local addresses as blocked", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.5.5", "192.168.1.1", "169.254.169.254", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:e000:1", "64:ff9b::a00:1", "64:ff9b::7f00:1", "2002:a00:1::", "fe80::1", "ff02::1"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    expect(isBlockedAddress("1.1.1.1")).toBe(false);
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("2606:4700::1111")).toBe(false);
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedAddress("64:ff9b::808:808")).toBe(false);
  });

  it("refuses private, local, and credentialed URLs before connecting", async () => {
    const http = new HttpInstrument();
    await expect(http.execute("http_get", { url: "http://127.0.0.1/" })).rejects.toThrow(/not allowed/);
    await expect(http.execute("http_get", { url: "http://169.254.169.254/latest/meta-data" })).rejects.toThrow(/not allowed/);
    await expect(http.execute("http_get", { url: "http://localhost/health" })).rejects.toThrow(/not allowed/);
    await expect(http.execute("http_get", { url: "http://user:secret@example.com/" })).rejects.toThrow(/credentials/);
    await expect(http.execute("http_get", { url: "file:///etc/passwd" })).rejects.toThrow(/http/);
  });
});

describe("workspace confinement", () => {
  let dir: string;
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("writes a dotted name and refuses a symlink that leaves the workspace", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "architect-safe-"));
    const root = path.join(dir, "ws");
    await mkdir(root);
    const outside = path.join(dir, "outside");
    await mkdir(outside);
    // A junction on Windows: directory symlinks there need admin rights or Developer Mode.
    await symlink(outside, path.join(root, "escape"), "junction");
    const ws = new WorkspaceInstrument(root);

    await ws.execute("workspace_write", { path: "..notes.txt", content: "kept" }, ctx);
    expect(await readFile(path.join(root, "..notes.txt"), "utf8")).toBe("kept");

    await expect(ws.execute("workspace_write", { path: "escape/pwned.txt", content: "no" }, ctx)).rejects.toThrow(/outside the workspace/);
    await expect(ws.execute("workspace_read", { path: "../outside" }, ctx)).rejects.toThrow(/outside the workspace/);
    await expect(readFile(path.join(outside, "pwned.txt"), "utf8")).rejects.toThrow();
  });

  it("will not edit an AI-excluded file, which would show its lines", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "architect-safe-"));
    const root = path.join(dir, "ws");
    await mkdir(root);
    await writeFile(path.join(root, ".architectignore"), ".env\n");
    await writeFile(path.join(root, ".env"), "KEY=secret\n");
    const ws = new WorkspaceInstrument(root);
    const r = await ws.execute("workspace_edit", { path: ".env", old_string: "KEY=", new_string: "KEY=" + "x" }, ctx);
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("secret");
    expect(await readFile(path.join(root, ".env"), "utf8")).toBe("KEY=secret\n");
  });

  it("refuses a path through a link whose target does not exist yet", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "architect-safe-"));
    const root = path.join(dir, "ws");
    await mkdir(root);
    const target = path.join(dir, "not-yet");
    await symlink(target, path.join(root, "gone"), "junction");
    const ws = new WorkspaceInstrument(root);
    await expect(ws.execute("workspace_write", { path: "gone/pwned.txt", content: "no" }, ctx)).rejects.toThrow(/broken link/);
    await expect(ws.execute("workspace_write", { path: "gone", content: "no" }, ctx)).rejects.toThrow(/broken link/);
    await expect(readFile(path.join(target, "pwned.txt"), "utf8")).rejects.toThrow();
  });
});
