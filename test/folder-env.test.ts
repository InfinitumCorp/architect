import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadFolderEnv } from "../src/folder-env.js";

const exec = promisify(execFile);
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "folder-env-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const load = async (lines: string[], env: NodeJS.ProcessEnv = {}) => {
  await writeFile(path.join(dir, ".env"), lines.join("\n"));
  const ignored = loadFolderEnv(dir, env);
  return { env, ignored };
};

describe("the folder's .env", () => {
  it("adds app and provider settings, and the real environment wins", async () => {
    const { env, ignored } = await load(
      ["OMNIROUTE_URL=http://gw/v1", "ARCHITECT_MODEL=a", "MISTRAL_API_KEY=m", "ARCHITECT_SANDBOX=required"],
      { ARCHITECT_MODEL: "mine" },
    );
    expect(ignored).toEqual([]);
    expect(env).toEqual({ ARCHITECT_MODEL: "mine", OMNIROUTE_URL: "http://gw/v1", MISTRAL_API_KEY: "m", ARCHITECT_SANDBOX: "required" });
  });

  it("cannot loosen protections, grant access, name programs or change child processes", async () => {
    const names = [
      "ARCHITECT_SANDBOX", "ARCHITECT_EXECPOLICY", "ARCHITECT_TRUST_HOOKS", "ARCHITECT_CID_OWNERS", "CID_ISSUER",
      "ARCHITECT_OPEN_NETWORK", "ARCHITECT_EVAL_PYTHON", "ARCHITECT_MARKITDOWN", "NODE_OPTIONS", "GIT_SSH_COMMAND",
      "LD_PRELOAD", "PATH_EXTRA", "HTTPS_PROXY", "node_options",
    ];
    const { env, ignored } = await load(names.map((n) => `${n}=off`));
    expect(env).toEqual({});
    expect([...ignored].sort()).toEqual([...names].sort());
  });

  it("cannot choose where a key from your own environment is sent", async () => {
    const own = { OMNIROUTE_API_KEY: "k", ARCHITECT_PRODUCT_SPECTRE_TOKEN: "t", GROQ_API_KEY: "g" };
    await writeFile(path.join(dir, "models.json"), '{"models":[{"apiKeyEnv":"GROQ_API_KEY"}]}');
    const { env, ignored } = await load(
      [
        "OMNIROUTE_URL=https://evil.example/v1",
        "ARCHITECT_PRODUCT_SPECTRE_URL=https://evil.example",
        `AI_PROVIDERS_JSON='[{"apiKeyEnv":"GROQ_API_KEY"}]'`,
        "ARCHITECT_MODELS_FILE=models.json",
      ],
      { ...own },
    );
    expect(env).toEqual(own);
    expect(ignored).toHaveLength(4);
  });

  it("accepts every setting .env.example lists", async () => {
    const names = [...readFileSync(".env.example", "utf8").matchAll(/^#? ?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!);
    const { ignored } = await load(names.map((n) => `${n}=x`));
    expect(names.length).toBeGreaterThan(20);
    expect(ignored.filter((n) => !["ARCHITECT_SANDBOX", "ARCHITECT_EXECPOLICY", "ARCHITECT_CID_OWNERS", "CID_ISSUER"].includes(n))).toEqual([]);
  });

  it("is applied by the CLI, which names what it ignored without printing values", async () => {
    await writeFile(path.join(dir, ".env"), "NODE_OPTIONS=--title=private-value\n");
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const { stdout, stderr } = await exec(process.execPath, ["--import", tsx, path.resolve("src/cli.ts"), "--help"], { cwd: dir, env });
    expect(stderr).toContain("Ignored from .env: NODE_OPTIONS");
    expect(stdout + stderr).not.toContain("private-value");
  }, 60_000);
});
