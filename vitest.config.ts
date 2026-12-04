import { configDefaults, defineConfig } from "vitest/config";

// Agent worktrees live under .claude/worktrees; keep their copies of the suite out of this run.
// End-to-end tests start servers and browsers; with every file in parallel on Windows they can need
// more than vitest's 5 s default, so allow 20 s before calling a test hung.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ".claude/**"], testTimeout: 20_000, hookTimeout: 20_000 },
});
