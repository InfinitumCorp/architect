import { tmpdir } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

// Agent worktrees live under .claude/worktrees; keep their copies of the suite out of this run.
// Many suites start real servers, git and child processes; with one worker per file, 5s is too tight
// on a loaded machine (Windows especially).
// The "not a git repository" tests use folders under the temp dir. Stop git's upward search there, so
// they still hold when TMPDIR itself sits inside a checkout (CI and agent sandboxes often do that).
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ".claude/**"], testTimeout: 30_000, hookTimeout: 30_000, env: { GIT_CEILING_DIRECTORIES: tmpdir() } },
});
