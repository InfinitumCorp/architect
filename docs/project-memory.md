# Project memory (ARCHITECT.md)

`ARCHITECT.md` holds standing instructions for the agent, read the way CLAUDE.md is.

- The root `ARCHITECT.md` applies everywhere in the project.
- An `ARCHITECT.md` in a subfolder applies to work on files in that folder. The nearest file comes last in the prompt, so it is the most specific.
- Every edit prompt (`rulesFor` in `src/code.ts`) includes the applicable files, up to 6,000 characters per file and 20,000 in total.
- Symlinked files, files excluded by `.architectignore` or `.cursorignore`, and paths containing `..` are never read.

Endpoints (loopback only):

- `GET /v1/code/memory?path=` returns the files that apply to `path`, root first.
- `POST /v1/code/memory` with `{ "content": "..." }` writes the root `ARCHITECT.md` atomically, capped at 64 KB. The file name is fixed and cannot come from the request.

Code: `src/project-memory.ts`. Tests: `test/project-memory.test.ts`.
