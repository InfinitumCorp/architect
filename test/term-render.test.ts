import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain JavaScript modules outside src/
import { nextPermissionMode, isPermissionMode, toolKind, toolHeadline, toolStatus, parseUnifiedDiff, diffStats, fmtTokens, contextPercent, formatFooter } from "../web/term/term-render.js";
// @ts-expect-error -- plain JavaScript modules outside src/
import { dispatchSlash, newSession, trimMessages, titleFrom, parseSession, upsertSession, findSession, MAX_SESSIONS } from "../web/term/term-session.js";
// @ts-expect-error -- plain JavaScript modules outside src/
import { parseInput } from "../web/term/term-input.js";

describe("permission modes", () => {
  it("cycles default → auto-edit → plan → yolo → default", () => {
    expect(nextPermissionMode("default")).toBe("auto-edit");
    expect(nextPermissionMode("auto-edit")).toBe("plan");
    expect(nextPermissionMode("plan")).toBe("yolo");
    expect(nextPermissionMode("yolo")).toBe("default");
    expect(nextPermissionMode("bogus")).toBe("default");
    expect(isPermissionMode("plan")).toBe(true);
    expect(isPermissionMode("root")).toBe(false);
  });
});

describe("tool-call blocks", () => {
  it("classifies tools as read, edit, run or search", () => {
    expect(toolKind("read_file")).toBe("read");
    expect(toolKind("edit_file")).toBe("edit");
    expect(toolKind("run_shell")).toBe("run");
    expect(toolKind("grep_code")).toBe("search");
  });

  it("builds a headline and a glyph for each status", () => {
    expect(toolHeadline("run_shell", { command: "npm test" })).toBe("Run(npm test)");
    expect(toolHeadline("read_file", { path: "src/a.ts" })).toBe("Read(src/a.ts)");
    expect(toolStatus("ok").glyph).toBe("✓");
    expect(toolStatus("error").glyph).toBe("✗");
    expect(toolStatus("nonsense").label).toBe("queued");
  });
});

describe("unified diffs", () => {
  const patch = [
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,3 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
    " export {};",
  ].join("\n");

  it("types each line and numbers old and new lines", () => {
    const lines = parseUnifiedDiff(patch);
    expect(lines[0]).toEqual({ kind: "meta", text: "--- a/src/a.ts" });
    expect(lines.find((l: { kind: string }) => l.kind === "file")).toEqual({ kind: "file", text: "src/a.ts" });
    expect(lines.filter((l: { kind: string }) => l.kind === "del")[0]).toMatchObject({ text: "const b = 2;", oldNo: 2 });
    expect(lines.filter((l: { kind: string }) => l.kind === "add")[0]).toMatchObject({ text: "const b = 3;", newNo: 2 });
    expect(lines.filter((l: { kind: string }) => l.kind === "ctx")[1]).toMatchObject({ oldNo: 3, newNo: 4 });
  });

  it("counts additions and removals", () => {
    expect(diffStats(parseUnifiedDiff(patch))).toEqual({ added: 2, removed: 1 });
  });
});

describe("footer and numbers", () => {
  it("formats tokens and context percent", () => {
    expect(fmtTokens(950)).toBe("950");
    expect(fmtTokens(12_400)).toBe("12.4k");
    expect(fmtTokens(2_500_000)).toBe("2.5M");
    expect(contextPercent(50, 200)).toBe(25);
    expect(contextPercent(500, 200)).toBe(100);
    expect(contextPercent(1, 0)).toBe(0);
  });

  it("shows model, folder, branch, context and mode", () => {
    const f = formatFooter({ model: "claude-sonnet-5-5", cwd: "~/app", branch: "main", used: 12_000, limit: 200_000, mode: "auto-edit" });
    expect(f).toBe("claude-sonnet-5-5 · ~/app · (main) · ctx 6% · 12.0k/200.0k · mode: auto-edit");
    expect(formatFooter({})).toBe("no model · mode: default");
  });
});

describe("slash command dispatch", () => {
  it("maps each command to an action", () => {
    expect(dispatchSlash(parseInput("/help"))).toEqual({ action: "help" });
    expect(dispatchSlash(parseInput("/model"))).toEqual({ action: "model-list" });
    expect(dispatchSlash(parseInput("/model x-1"))).toEqual({ action: "model", model: "x-1" });
    expect(dispatchSlash(parseInput("/resume"))).toEqual({ action: "resume", session: null });
    expect(dispatchSlash(parseInput("/memory use pnpm"))).toEqual({ action: "memory-add", note: "use pnpm" });
    expect(dispatchSlash(parseInput("/permissions yolo"))).toEqual({ action: "permissions-set", mode: "yolo" });
    expect(dispatchSlash(parseInput("/permissions"))).toEqual({ action: "permissions-show" });
    expect(dispatchSlash(parseInput("/init")).action).toBe("init");
    expect(dispatchSlash(parseInput("/compact")).action).toBe("compact");
    expect(dispatchSlash(parseInput("/exit")).action).toBe("exit");
  });

  it("reports unknown commands and bad modes instead of throwing", () => {
    expect(dispatchSlash(parseInput("/zap")).action).toBe("error");
    expect(dispatchSlash(parseInput("/permissions root"))).toMatchObject({ action: "error" });
  });
});

describe("saved sessions", () => {
  const t0 = 1_700_000_000_000;

  it("titles a session from its first user message", () => {
    expect(titleFrom([{ role: "user", text: "Fix the login bug\nmore detail" }])).toBe("Fix the login bug");
    expect(titleFrom([])).toBe("");
  });

  it("round-trips through JSON and drops malformed messages", () => {
    const s = { ...newSession({ id: "s-1", model: "m", now: t0 }), messages: [{ role: "user", text: "hi" }, { role: "tool", text: "x" }, null] };
    const back = parseSession(JSON.stringify(s));
    expect(back).toMatchObject({ id: "s-1", model: "m", mode: "default", title: "hi" });
    expect(back.messages).toEqual([{ role: "user", text: "hi" }]);
  });

  it("refuses data from another version or that is not JSON", () => {
    expect(parseSession("{not json")).toBeNull();
    expect(parseSession({ v: 99, id: "x" })).toBeNull();
    expect(parseSession({ v: 1 })).toBeNull();
  });

  it("keeps the newest messages and the newest sessions", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ role: "user", text: String(i) }));
    expect(trimMessages(many, 2).map((m: { text: string }) => m.text)).toEqual(["3", "4"]);
    let list: Array<{ id: string; updatedAt: number }> = [];
    for (let i = 0; i < MAX_SESSIONS + 3; i++) list = upsertSession(list, { id: `s${i}`, updatedAt: t0 + i });
    expect(list).toHaveLength(MAX_SESSIONS);
    expect(list[0].id).toBe(`s${MAX_SESSIONS + 2}`);
  });

  it("finds a session by id, unique prefix, or newest", () => {
    const list = [
      { id: "abc-1", updatedAt: 2 },
      { id: "abd-2", updatedAt: 1 },
    ];
    expect(findSession(list, "")?.id).toBe("abc-1");
    expect(findSession(list, "abd")?.id).toBe("abd-2");
    expect(findSession(list, "ab")).toBeNull();
    expect(findSession(list, "abc-1")?.id).toBe("abc-1");
  });
});
