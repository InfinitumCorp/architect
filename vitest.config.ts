import { configDefaults, defineConfig } from "vitest/config";

// Agent worktrees live under .claude/worktrees; keep their copies of the suite out of this run.
// Many suites start real servers, git and child processes; with one worker per file, 5s is too tight
// on a loaded machine (Windows especially).
// test/setup/git-ceiling.ts keeps git from escaping os.tmpdir() into an enclosing repo.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ".claude/**"], testTimeout: 30_000, hookTimeout: 30_000, setupFiles: ["test/setup/git-ceiling.ts"] },
});
