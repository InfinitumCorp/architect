import { describe, expect, it } from "vitest";
import { repeatableCommands } from "../src/architect.js";
import { DEFAULT_POLICY, evaluateCommand } from "../src/sandbox/execpolicy.js";
import type { Run } from "../src/types.js";

const on = (platform: NodeJS.Platform) => (c: string) => evaluateCommand(c, DEFAULT_POLICY, platform).decision;

describe.each(["linux", "win32"] as const)("command policy on %s", (platform) => {
  const decide = on(platform);

  it.each([
    "git -C . push origin main",
    "git -c core.pager=cat push",
    "git --git-dir .git reset --hard",
    "kubectl -n prod delete pod x",
    "gh -R owner/repo pr merge 1",
    "npm --prefix packages/a publish",
    'bash -lc "git push"',
    "sh -ec 'rm -rf x'",
    'timeout 5 bash -c "git push"',
    "env FOO=1 python3 -c \"import os\"",
    "powershell -command git push",
    "powershell -EncodedCommand ZwBpAHQA",
    "pwsh -enc ZwBpAHQA",
    "if true; then git push; fi",
    "! git push",
    'echo "git push" | sh',
    "echo x | bash -s -- y",
    'psql "$DATABASE_URL" -c "DROP TABLE users"',
    'echo "truncate table t" | mysql app',
  ])("asks before %s", (command) => {
    expect(decide(command)).toBe("approve");
  });

  it.each([
    "git -C . status",
    "git log --oneline",
    "kubectl -n prod get pods",
    "npm test",
    "bash -e scripts/build.sh",
    "node scripts/build.mjs --port 3",
    "cat data.json | node scripts/parse.js",
    'grep -ri "drop table" migrations',
    "if [ -f a ]; then cat a; fi",
  ])("leaves %s alone", (command) => {
    expect(decide(command)).toBe("allow");
  });
});

describe("cmd.exe reading of a command line", () => {
  const win = on("win32");
  it.each([
    "echo ' & git push origin main & '",
    "gi^t push",
    "C:\\Git\\bin\\git.exe push",
    'CMD /C "git push"',
    "rd /s /q build",
    "erase /q *.txt",
  ])("asks before %s", (command) => {
    expect(win(command)).toBe("approve");
  });

  it("still denies a full-path shutdown", () => {
    expect(win("C:\\Windows\\System32\\shutdown.exe /s")).toBe("deny");
  });
});

describe("the verifier cannot repeat an irreversible command", () => {
  it("offers only the commands that needed no approval", () => {
    const action = (command: string, risk: string) => ({ tool: "workspace_run", stepId: "s1", outcome: "executed", risk, input: { command } });
    const run = { actions: [action("npm test", "write"), action("npm publish", "irreversible")] } as unknown as Run;
    expect([...repeatableCommands(run)]).toEqual(["npm test"]);
  });
});
