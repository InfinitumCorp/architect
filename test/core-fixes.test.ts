import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Architect } from "../src/architect.js";
import { CheckpointStore } from "../src/code-checkpoints.js";
import { CodebaseService, parseFileBlocks } from "../src/code.js";
import { WorkspaceInstrument } from "../src/instruments/workspace.js";
import { parseRule, ruleMatches } from "../src/project-rules.js";
import { RunSupervisor } from "../src/supervisor.js";
import { ScriptedBrain, text, toolUse } from "./helpers.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "core-fixes-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const draft = {
  summary: "check",
  permissions: ["workspace.read" as const, "workspace.write" as const],
  startUrl: null,
  steps: [{ title: "Look", instruction: "look", instruments: ["workspace"], checkpoint: false }],
  successCriteria: ["tests pass"],
};

async function runWithVerdict(name: string, verdict: Record<string, unknown>) {
  const ws = new WorkspaceInstrument(path.join(dir, name, "ws"));
  await mkdir(ws.root, { recursive: true });
  const brain = new ScriptedBrain(draft, [
    () => [toolUse("workspace_write", { path: "a.txt", content: "a" })],
    () => [toolUse("step_complete", { summary: "done" })],
    () => [toolUse("submit_verdict", verdict)],
  ]);
  const architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, name, "data") });
  return architect.perform(await architect.start("check", { autonomy: "autopilot" }));
}

describe("verdicts", () => {
  it('does not read the string "false" as a pass', async () => {
    const run = await runWithVerdict("no", { passed: "false", summary: "no", criteria: [{ criterion: "tests pass", met: "false", evidence: "x" }] });
    expect(run.status).toBe("failed");
    expect(run.verdict?.criteria[0]?.met).toBe(false);
  });

  it("fails when the passed flag is true but a criterion is not met", async () => {
    const run = await runWithVerdict("part", { passed: true, summary: "no", criteria: [{ criterion: "tests pass", met: "false", evidence: "x" }] });
    expect(run.status).toBe("failed");
  });

  it('accepts the string "true"', async () => {
    const run = await runWithVerdict("yes", { passed: "true", summary: "ok", criteria: [{ criterion: "tests pass", met: "true", evidence: "x" }] });
    expect(run.status).toBe("succeeded");
  });
});

describe("text-only replies", () => {
  it("limits them in a row, not across a long step", async () => {
    const ws = new WorkspaceInstrument(path.join(dir, "nudge", "ws"));
    await mkdir(ws.root, { recursive: true });
    const chatty = () => [text("thinking out loud")];
    const act = () => [toolUse("workspace_write", { path: "a.txt", content: "a" })];
    // Three text-only replies, a tool, three more, a tool: six in all, never four in a row.
    const brain = new ScriptedBrain(draft, [
      chatty, chatty, chatty, act, chatty, chatty, chatty, act,
      () => [toolUse("step_complete", { summary: "done" })],
      () => [toolUse("submit_verdict", { passed: true, summary: "ok", criteria: [{ criterion: "tests pass", met: true, evidence: "x" }] })],
    ]);
    const architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, "nudge", "data") });
    const run = await architect.perform(await architect.start("check", { autonomy: "autopilot" }));
    expect(run.status).toBe("succeeded");
  });
});

describe("approvals", () => {
  it("can be answered the moment they are announced", async () => {
    const ws = new WorkspaceInstrument(path.join(dir, "apr", "ws"));
    await mkdir(ws.root, { recursive: true });
    const brain = new ScriptedBrain({ ...draft, permissions: ["workspace.read", "workspace.write", "shell"] as never }, [
      () => [toolUse("workspace_run", { command: 'node -e "process.exit(0)" -- git push' })],
      () => [toolUse("step_complete", { summary: "done" })],
      () => [toolUse("submit_verdict", { passed: true, summary: "ok", criteria: [{ criterion: "tests pass", met: true, evidence: "x" }] })],
    ]);
    const architect = new Architect({ brain, instruments: [ws], dataDir: path.join(dir, "apr", "data"), approvalTimeoutMs: 10_000 });
    let answered: boolean | undefined;
    architect.on("event", (ev) => {
      if (ev.type === "approval.requested") answered = architect.decide(String((ev.data as { id: string }).id), { approved: true });
    });
    const run = await architect.perform(await architect.start("push", { autonomy: "accompaniment" }));
    expect(answered).toBe(true);
    expect(run.actions[0]?.approval?.approved).toBe(true);
  });
});

describe("workspace_edit", () => {
  const ctx = { addEvidence: () => {} } as never;

  it("keeps CRLF when one line becomes two", async () => {
    const ws = new WorkspaceInstrument(path.join(dir, "crlf"));
    await mkdir(ws.root, { recursive: true });
    await writeFile(path.join(ws.root, "a.js"), "const a = 1;\r\nend();\r\n");
    await ws.execute("workspace_edit", { path: "a.js", old_string: "const a = 1;", new_string: "const a = 1;\nconst b = 2;" }, ctx);
    expect(await readFile(path.join(ws.root, "a.js"), "utf8")).toBe("const a = 1;\r\nconst b = 2;\r\nend();\r\n");
  });

  it("refuses to rewrite a file that is not UTF-8", async () => {
    const ws = new WorkspaceInstrument(path.join(dir, "latin"));
    await mkdir(ws.root, { recursive: true });
    const bytes = Buffer.from("caf\xe9\nx = 1\n", "latin1");
    await writeFile(path.join(ws.root, "a.txt"), bytes);
    const res = await ws.execute("workspace_edit", { path: "a.txt", old_string: "x = 1", new_string: "x = 2" }, ctx);
    expect(res.isError).toBe(true);
    expect(await readFile(path.join(ws.root, "a.txt"))).toEqual(bytes);
  });
});

describe("checkpoints", () => {
  it("restores the exact bytes: mixed line endings and non-UTF-8 files", async () => {
    const root = path.join(dir, "cp");
    await mkdir(root, { recursive: true });
    const mixed = Buffer.from("a\r\nb\r\nc\n");
    const latin = Buffer.from("caf\xe9\r\n", "latin1");
    await writeFile(path.join(root, "mixed.txt"), mixed);
    await writeFile(path.join(root, "latin.txt"), latin);
    const store = new CheckpointStore(new CodebaseService(root, { brainFor: () => undefined as never }));
    const cp = await store.save(["mixed.txt", "latin.txt"]);
    await writeFile(path.join(root, "mixed.txt"), "changed\r\n");
    await writeFile(path.join(root, "latin.txt"), "changed\r\n");
    await store.restore(cp.id);
    expect(await readFile(path.join(root, "mixed.txt"))).toEqual(mixed);
    expect(await readFile(path.join(root, "latin.txt"))).toEqual(latin);
  });

  it("never shows a checkpoint (earlier contents of an excluded .env) as a new file in the diff", async () => {
    const { execFileSync } = await import("node:child_process");
    const root = path.join(dir, "cp-git");
    await mkdir(root, { recursive: true });
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: root, stdio: "ignore" });
    git("init", "-q");
    await writeFile(path.join(root, "a.txt"), "a\n");
    await writeFile(path.join(root, ".gitignore"), ".env\n");
    git("add", "a.txt", ".gitignore");
    git("commit", "-qm", "init");
    await writeFile(path.join(root, ".env"), "API=secret123\n");
    const code = new CodebaseService(root, { brainFor: () => undefined as never });
    await new CheckpointStore(code).save([".env"]);
    expect(existsSync(path.join(root, ".architect", ".gitignore"))).toBe(true);
    const { diff } = await code.diff();
    expect(diff).not.toContain("secret123");
    expect(diff).not.toContain(".architect");
  });
});

describe("run folders", () => {
  it("prepares the folder again after setup failed", async () => {
    const supervisor = new RunSupervisor({ baseDir: path.join(dir, "sup"), hooks: { afterCreate: "exit 1" } });
    await expect(supervisor.acquire("run_1")).rejects.toThrow(/afterCreate/);
    expect(existsSync(supervisor.rootFor("run_1"))).toBe(false);
    await expect(supervisor.acquire("run_1")).rejects.toThrow(/afterCreate/);
  });
});

describe("project rule globs", () => {
  it("expands braces", () => {
    const rule = parseRule("r.mdc", "---\nglobs: **/*.{ts,tsx}, docs/**\n---\nbody");
    expect(rule.globs).toEqual(["**/*.{ts,tsx}", "docs/**"]);
    expect(ruleMatches(rule, "src/a.ts")).toBe(true);
    expect(ruleMatches(rule, "src/ui/b.tsx")).toBe(true);
    expect(ruleMatches(rule, "docs/x.md")).toBe(true);
    expect(ruleMatches(rule, "src/a.js")).toBe(false);
  });
});

describe("file blocks in a prose reply", () => {
  it("keeps a file that contains code fences whole", () => {
    const readme = "# Title\n\n```bash\nnpm test\n```\n\nThe end.\n";
    const reply = `File: README.md\n\`\`\`markdown\n${readme}\`\`\`\n\nFile: src/a.ts\n\`\`\`ts\nexport const a = 1;\n\`\`\`\n`;
    expect(parseFileBlocks(reply)).toEqual([
      { path: "README.md", content: readme },
      { path: "src/a.ts", content: "export const a = 1;\n" },
    ]);
  });

  it("drops a block that was cut off", () => {
    expect(parseFileBlocks("File: a.ts\n```ts\nconst a =")).toEqual([]);
  });
});
