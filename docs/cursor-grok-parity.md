# ARCHITECT: Cursor and Grok feature parity map

Status of the Cursor and Grok product features inside ARCHITECT (the Code IDE, Agents, VEIL and SCALVS surfaces). "In repo" means the capability exists in code behind the current UI. "Gap" means it is not there yet. No UI has been added or changed for this list; gaps are either backend work or need a UI decision first.

| Feature (source product) | Status | Where |
|---|---|---|
| Tab / inline completion (Cursor) | In repo | `src/code-assist.ts` (`complete`) |
| Agent / Composer loop with checkpoints (Cursor) | In repo | `src/agentic.ts`, `src/code-checkpoints.ts` |
| Bugbot-style diff review (Cursor) | In repo | `src/code-assist.ts` (`reviewChanges`), `src/github-webhook.ts` |
| Commit message, PR description, release notes (Cursor) | In repo | `src/code-assist.ts` |
| Terminal Cmd-K command (Cursor) | In repo | `src/code-assist.ts` (`terminalCommand`) |
| Explain selection, find references, rename symbol (Cursor) | In repo | `src/code-assist.ts`, `src/code-symbols.ts` |
| Source control views: status, branches, log, blame, stashes, show, diff | In repo | `src/code-git.ts` |
| Git worktrees: listing, and create/remove for parallel agent runs (Cursor parallel agents) | In repo | `src/code-git.ts` (`gitWorktrees`), `GET /v1/code/git/worktrees`; `POST /v1/code/git/worktrees` creates only in the sibling `<repo>-worktrees` folder and removes only linked worktrees (no `--force`) |
| MCP client (Cursor, Grok) | In repo | `src/mcp.ts` |
| User rules and project rules (Cursor rules) | In repo | `src/user-rules.ts`, `src/project-rules.ts` |
| Project commands and hooks | In repo | `src/project-commands.ts`, `src/project-hooks.ts` |
| Notepads | In repo | `src/notepads.ts` |
| Parallel research subagents (Cursor subagents) | In repo | `src/code-subagents.ts` |
| Codebase search and @-mentions, @docs (Cursor) | In repo | `src/codebase-search.ts`, `src/mentions.ts`, `src/docs.ts` |
| Deep search and web search (Grok) | In repo | `src/deep-search.ts`, `src/search/` |
| Memory (Grok) | In repo | `src/memory.ts` |
| Routines and schedules (Grok scheduled tasks) | In repo | `src/routines.ts`, `src/schedules.ts` |
| Image and video generation in the Code IDE (Grok Imagine) | In repo | `src/code-images.ts`, `src/code-videos.ts` |
| Diagrams (Grok) | In repo | `src/code-diagram.ts` |
| Voice input (Grok voice) | Gap | No speech input in `web/index.html`. Adding a microphone control changes the UI, so it waits for a UI decision |
| Background cloud agents (Cursor) | Gap | ARCHITECT runs locally or on the hosted Worker. Needs a runner design |

The commercial parity map has no military feature. :\ARCHITECT\ MIL (ODIN° Decide layer) is a separate package in `mil/` and is not part of this commercial product.
