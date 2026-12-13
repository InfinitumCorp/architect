import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Suites create throwaway folders under os.tmpdir() and some assert "not a git repo". If the temp dir
// itself sits inside a git checkout (e.g. TMPDIR pointed into a workspace), git would walk up and find
// that outer repo, making those assertions depend on the machine. Stop git discovery at the temp dir;
// repos created *inside* it are still found normally. Child git processes inherit process.env.
// Imported first by the suites that assert "no repo" (code-git, code-assist-*), rather than via
// vitest setupFiles, so vitest.config.ts stays as on main.
const ceiling = (() => {
  try {
    return realpathSync(tmpdir());
  } catch {
    return tmpdir();
  }
})();
const existing = process.env.GIT_CEILING_DIRECTORIES;
const entries = existing ? existing.split(path.delimiter) : [];
if (!entries.includes(ceiling)) process.env.GIT_CEILING_DIRECTORIES = [...entries, ceiling].filter(Boolean).join(path.delimiter);
