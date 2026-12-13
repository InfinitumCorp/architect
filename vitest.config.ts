import { configDefaults, defineConfig } from "vitest/config";

// Agent worktrees live under .claude/worktrees; keep their copies of the suite out of this run.
// mil/ is a separate package with its own install and its own vitest run (.github/workflows/mil.yml).
// Many suites start real servers, git and child processes; with one worker per file, 5s is too tight
// on a loaded machine (Windows especially).
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ".claude/**", "mil/**"], testTimeout: 30_000, hookTimeout: 30_000 },
});
