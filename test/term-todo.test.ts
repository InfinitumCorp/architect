import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain JavaScript module outside src/
import { normaliseTodoStatus, normaliseTodo, parseTodoMarkdown, todoList, todoProgress, formatTodoLines, MAX_TODOS } from "../web/term/term-todo.js";

describe("todo status", () => {
  it("maps loose status words onto pending, doing and done", () => {
    expect(normaliseTodoStatus("x")).toBe("done");
    expect(normaliseTodoStatus("Completed")).toBe("done");
    expect(normaliseTodoStatus("in_progress")).toBe("doing");
    expect(normaliseTodoStatus("~")).toBe("doing");
    expect(normaliseTodoStatus("whatever")).toBe("pending");
    expect(normaliseTodoStatus(undefined)).toBe("pending");
  });

  it("drops empty items and keeps one line of text", () => {
    expect(normaliseTodo({ text: "   " })).toBeNull();
    expect(normaliseTodo({ content: "first\nsecond", status: "done" })).toEqual({ text: "first second", status: "done" });
  });
});

describe("todo parsing", () => {
  it("reads markdown checklists and ignores other lines", () => {
    const md = ["Plan:", "- [x] write the parser", "* [ ] add tests", "2. [~] wire the view", "plain text", "- not a box"].join("\n");
    expect(parseTodoMarkdown(md)).toEqual([
      { text: "write the parser", status: "done" },
      { text: "add tests", status: "pending" },
      { text: "wire the view", status: "doing" },
    ]);
  });

  it("accepts an array, or a JSON string of one, and falls back to markdown", () => {
    expect(todoList([{ text: "a", status: "done" }, { text: "" }])).toEqual([{ text: "a", status: "done" }]);
    expect(todoList('[{"content":"b","status":"in_progress"}]')).toEqual([{ text: "b", status: "doing" }]);
    expect(todoList("- [x] c")).toEqual([{ text: "c", status: "done" }]);
    expect(todoList(42)).toEqual([]);
  });

  it("caps the number of items", () => {
    const many = Array.from({ length: MAX_TODOS + 10 }, (_, i) => ({ text: `t${i}` }));
    expect(todoList(many)).toHaveLength(MAX_TODOS);
  });
});

describe("todo progress and footer", () => {
  const list = [
    { text: "a", status: "done" },
    { text: "b", status: "doing" },
    { text: "c", status: "pending" },
    { text: "d", status: "done" },
  ];

  it("counts each status and rounds the percentage", () => {
    expect(todoProgress(list)).toEqual({ total: 4, done: 2, doing: 1, pending: 1, percent: 50 });
    expect(todoProgress([])).toEqual({ total: 0, done: 0, doing: 0, pending: 0, percent: 0 });
  });

  it("draws a summary line and one glyph line per item; nothing when empty", () => {
    expect(formatTodoLines([])).toEqual([]);
    expect(formatTodoLines(list)).toEqual(["Plan 2/4 done (50%)", "  ☑ a", "  ◐ b", "  ☐ c", "  ☑ d"]);
  });
});

describe("plan block in a reply", () => {
  it("turns a reply's checklist into progress and glyph lines", () => {
    const reply = "Here is the plan.\n- [x] read the code\n- [~] wire the view\n- [ ] add tests";
    expect(formatTodoLines(parseTodoMarkdown(reply))).toEqual([
      "Plan 1/3 done (33%)",
      "  ☑ read the code",
      "  ◐ wire the view",
      "  ☐ add tests",
    ]);
  });

  it("draws nothing for a reply without a checklist", () => {
    expect(formatTodoLines(parseTodoMarkdown("Just prose, no boxes."))).toEqual([]);
  });
});
