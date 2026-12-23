import { describe, expect, it } from "vitest";
import { runCommandLine } from "../src/proc.js";

const node = (code: string) => `node -e "${code}"`;

describe("runCommandLine", () => {
  it("captures stdout and a zero exit code", async () => {
    const r = await runCommandLine(node("console.log('hi')"), { timeoutMs: 20_000 });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("hi");
    expect(r.timedOut).toBe(false);
  });

  it("captures stderr and a non-zero exit code", async () => {
    const r = await runCommandLine(node("console.error('bad');process.exit(3)"), { timeoutMs: 20_000 });
    expect(r.code).toBe(3);
    expect(r.stderr.trim()).toBe("bad");
  });

  it("does not hang on a command that waits for stdin", async () => {
    const r = await runCommandLine(node("process.stdin.on('end',()=>console.log('eof')).resume()"), { timeoutMs: 20_000 });
    expect(r.stdout.trim()).toBe("eof");
    expect(r.code).toBe(0);
  });

  it("kills a command that exceeds the timeout and reports a failing code", async () => {
    const r = await runCommandLine(node("setTimeout(()=>{},60000)"), { timeoutMs: 500 });
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0);
  }, 15_000);
});
