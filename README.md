# Conductor · :\ARCHITECT\™

Browser and Android setup: [Conductor Podium](BROWSER.md) · [Android client](android/README.md).

**Intent in. Outcome out.** :\ARCHITECT\ is Infinitum's AI execution engine. Describe an outcome; Architect writes the plan, operates the interfaces (a real browser, your project folder, APIs and other Infinitum products), and proves the result is done before it says so.

It is also the **action layer for the Infinitum ecosystem**: when Spectre spots a renewal risk, METATRON¹⁰⁰ flags an event or [HRVST] captures a fault, a signal starts a plan and Architect turns it into finished work — with a person's approval at every step that matters.

> You set the direction. Architect carries it through.

## How it works

| | | |
|---|---|---|
| **01 Compose** | Write the **plan** | An executable plan: steps, permissions, checkpoints and a definition of success |
| **02 Connect** | Choose the **Instruments** | `browser` (Playwright/Chromium), `workspace` (files + shell), `http`, `ecosystem` (Infinitum products) |
| **03 Perform** | Run the **Performance** | An Observe → Think → Act loop on Claude. Every action is recorded with its risk, outcome and evidence |
| **04 Verify** | **Prove it worked** | An independent verifier with read-only tools checks every success criterion against live state and evidence; it may re-run, exactly, the commands the performer ran (such as `npm test`), and nothing else |

### Three levels of autonomy

| Level | Reads | Routine writes | Irreversible (submit, pay, send, delete, publish, push) |
|---|---|---|---|
| **Rehearsal** | run | drafted, not run | drafted, not run |
| **Accompaniment** (default) | run | run | pause for approval |
| **Autopilot** | run | run | pause, unless the plan holds `standing.irreversible` |

The gate (`src/policy.ts`) is pure and deterministic. A tool whose permission the plan was not granted is blocked at every level.

### Encore · Recover · Handoff

- **Encore** — rerun a plan with new inputs (`{{name}}` placeholders in step instructions).
- **Recover** — resume a failed or handed-off run; completed steps are not repeated and the performer sees what the last attempt did.
- **Handoff** — when Architect needs a person (sign-in, CAPTCHA, payment details, a judgment call) it writes `handoff/HANDOFF.md`, the browser session state and a last screenshot, then stops.

### Proof Receipts™ — outcomes you can keep

Every run that passes verification seals a receipt into a local, tamper-evident hash chain: goal, verdict, evidence digest, model and spend. No network, no key, no chain required — with Firmament Network connected, the same digest carries an on-chain attestation; without it, you still hold proof that survives any later editing of history (any change to a past receipt breaks its chain loudly).

```bash
architect receipts              # show the chain of verified outcomes
architect receipts --verify     # re-walk every hash from genesis to head
GET /v1/receipts                # JSON chain  ·  GET /v1/receipts/verify → { ok, length }
```

### LLM harness AutoDetect — Architect finds its own brains

Architect scans this machine and your environment for places an LLM is already running or keyed — Ollama (`:11434`), LM Studio (`:1234`), llama.cpp (`:8080`), vLLM (`:8000`) on loopback, plus OpenRouter, Groq, Together, Mistral, DeepSeek, xAI and Fireworks keys in the environment — knocks once on each (a single one-token request), and reports who answered. Adopted providers join the routing fallback chain behind every explicitly configured source; nothing proprietary is used unless it was already configured by name.

```bash
architect models detect         # scan + probe; prints what answered, writes nothing
architect models detect --apply # adopt what answered (.architect/detected-models.json)
GET /v1/detect                  # same scan over the API (loopback only)
```

Secrets never enter reports or cache: entries carry env-var *names*, never key values. `ARCHITECT_AUTODETECT=off` turns adoption off entirely.

### Estimates and spending limits

Every plan shows a cost estimate before it runs, and every run tracks tokens and dollars as it goes (CLI, app, `run.usage`). Give a limit with `--budget 5` (or `budgetUsd` in the API): when it is reached, Architect hands off instead of continuing, and `recover --budget 10` resumes with a higher limit.

### Saved plans, the Marketplace and Autopilot schedules

```bash
architect save run_ab12cd34 supplier-quote          # keep a plan that worked
architect play supplier-quote -i supplier="Globex"  # rerun it with new inputs
architect export supplier-quote > quote.json         # Marketplace package (SHA-256 digest)
architect import quote.json                          # install one; tampered packages are rejected
architect schedule add weekly-quotes --score supplier-quote --daily 09:00 -i supplier=Acme --budget 3
```

A plan installed from someone else is untrusted: when it is played, its permissions are re-clamped to your account's ceiling and its instruments to the ones you have. Schedules run on Autopilot inside `architect serve` and never overlap themselves. A `--daily` schedule first runs at the next time it names (saving a 09:00 schedule in the evening waits for the morning); if `serve` was down at that time, it runs once later the same day. `-p` on `schedule add` (or `permissions` in `POST /v1/schedules`) limits what each of its runs may do; saving a schedule again without it removes the limit.

**Office hours** — schedules may fire only inside a weekly window you define (server-local time; spans may wrap past midnight):

```bash
architect schedule add nightly-inbox --score inbox-triage --every 30 --from 22:00 --to 06:00
architect schedule add weekday-reports --score daily-report --daily 17:00 --days mon,tue,wed,thu,fri
```

### Safe by design

- Permissions belong to the plan and the account (`permissionCeiling`). The model proposes; the ceiling disposes. Nothing read during a run can expand them.
- Every tool output reaches the model wrapped as `<tool_output trust="untrusted">`, and the prompts treat it as data, never instructions.
- Architect never types into password or payment-card fields, never creates accounts and never solves CAPTCHAs — those become a Handoff.
- Workspace paths are confined to the workspace folder; browser hosts can be allow-listed (`--allow-host`).
- Verified outcomes are attested on **Firmament Network** when it is connected (SHA-256 digest of plan, verdict and evidence).

## Quick start

```bash
npm install
npx playwright install chromium
export OMNIROUTE_API_KEY=...        # OmniRoute at http://localhost:20128 (open-weight models)
npm run build
```

```bash
# Rehearse first: plan and draft, change nothing
node dist/cli.js run "Find the three cheapest 27-inch 4K monitors on example-shop.com and list them with prices" -a rehearsal --headed

# Accompaniment: runs routine steps, asks before anything irreversible
node dist/cli.js run "Add a /healthz endpoint to this project, run the tests, and fix anything that fails" -w ../my-app

# Rerun a plan with new inputs
node dist/cli.js encore run_ab12cd34 -i supplier="Acme Corp"

# Resume after a failure or handoff
node dist/cli.js recover run_ab12cd34

# API + app (live view, approvals, evidence)
ARCHITECT_CID_OWNERS=you@example.com node dist/cli.js serve   # http://localhost:7337, sign in with Cumulus ID
```

## Folding Architect into every Infinitum product

Each product integrates in one of three ways:

**1. Call it (SDK).** Dependency-free, runs in Node, browsers, VEIL</> and edge runtimes.

```ts
import { ArchitectClient } from "architect/sdk";
const architect = new ArchitectClient({ baseUrl: process.env.ARCHITECT_URL, token: process.env.ARCHITECT_TOKEN });

const run = await architect.run({ goal: "Compare these suppliers, prepare the order and bring me the final price for approval" });
for await (const ev of architect.events(run.id)) console.log(ev.type, ev.data);
```

**2. Signal it (triggers).** A product posts a signal; a matching rule starts a plan.

```ts
await architect.signal("spectre", "renewal_risk", { account: "Acme", owner: "dana@acme.example", reason: "usage down 40%" });
```

Rules live in `architect.triggers.json` (see `architect.triggers.example.json`). Built-in defaults cover Spectre `renewal_risk`, [HRVST] `fault`, METATRON¹⁰⁰ `event` and Cumulus://Cloud `alert`. Signal payloads are flattened into the goal as data. `architect serve` does not start with a rules file it cannot read (a misspelled autonomy or permission, broken JSON).

**3. Be played by it (Architect action contract).** A product exposes actions Architect can call as an Instrument. `architect/adapter` implements the contract in a few lines (see [examples/spectre-adapter.ts](examples/spectre-adapter.ts)):

```ts
import { createActionHandler } from "architect/adapter";
const architect = createActionHandler({
  token: process.env.ARCHITECT_PRODUCT_TOKEN,
  actions: {
    find_account:   { description: "Look up an account", risk: "read",  run: ({ query }) => crm.find(query) },
    draft_followup: { description: "Save a draft email", risk: "write", run: (p) => crm.draft(p) },
  },
});
http.createServer(async (req, res) => { if (await architect(req, res)) return; /* your app */ });
```

The wire format:

```
GET  {baseUrl}/architect/v1/actions            -> [{ name, description, risk }]
POST {baseUrl}/architect/v1/actions/{action}   <- { runId, payload }   -> JSON
```

Configure with `ARCHITECT_PRODUCT_<KEY>_URL` / `ARCHITECT_PRODUCT_<KEY>_TOKEN` for `scalvs`, `spectre`, `hrvst`, `metatron`, `cumulus`, `firmament`, `veil`, `throne`, `fabric`, `eidetic`, `eon`, `conjure`.

| Product | Role with :\ARCHITECT\ |
|---|---|
| SCALVS.ai | the intelligence behind every step (swap in via the `Brain` interface) |
| +SPCTR (Spectre) | CRM follow-ups and routing; renewal-risk triggers |
| [HRVST] | Observe → Understand → Act: field faults become tickets |
| METATRON¹⁰⁰ | event triggers |
| Cumulus://Cloud | secure execution environments; alert triggers |
| Firmament Network | verified-outcome attestation (`attest` action) |
| VEIL</> | Architect in the browser sidebar via the SDK |
| #THRONE | local / on-prem runs: point `Brain` at a local model, run `serve` on the box |
| CONJURE | pre-flight rehearsal of a plan's stakeholder reactions (planned) |

`:\ARCHITECT\ MIL` (ODIN° Decide layer) is a separate package in [`mil/`](mil/README.md). It is not part of this commercial build. On accredited infrastructure it turns an approved plan into tasks for people, aircraft and systems, and it requires commander approval at every step.

## Web app and Android app

**Web app.** `architect serve` serves the app at http://localhost:7337. It is an installable web app: in Chrome or Edge choose *Install app*, or on a phone *Add to Home screen*. The page shell works offline, and runs always go to the live API.

**Android app.** `com.infinitum.architect` is a native shell around the web app. People sign in with Cumulus://ID (or create one in the same flow) and can point it at another server address. It is a Gradle project in `android/` (you need the Android SDK and JDK 17+; the wrapper downloads Gradle):

```bash
cd android
./gradlew assembleDebug         # -> build/outputs/apk/debug/architect-debug.apk
./gradlew testDebugUnitTest     # JVM tests for the ID token check
adb install -r build/outputs/apk/debug/architect-debug.apk
```

**Ads (AdMob).** The Google Mobile Ads SDK and the User Messaging Platform are wired in (`Ads.java`, `AdsConfig.java`). Consent is asked through UMP first; then one adaptive banner loads into a slot under the existing screens. The slot is `GONE` until a banner has actually loaded, so with ads off, consent refused or no fill the app looks exactly as before. Debug builds use Google's TEST banner (`ca-app-pub-3940256099942544/6300978111`); release builds use Architect's unit `ca-app-pub-7308175971826620/3016316548` under App ID `ca-app-pub-7308175971826620~4710486258`. A TEST-only interstitial id is defined for debug builds; release has no interstitial until Architect has its own unit. `AdsConfig.ADS_ENABLED` is `true`: debug builds only ever request the TEST units, release builds the Architect banner.

The app counts screen views and sessions with the official Amplitude Android SDK (`ArchitectApp.java`): no autocapture of taps or text, no session replay, no IP address, location or advertising IDs, US region.

To reach the server over USB, run `adb reverse tcp:7337 tcp:7337` and use http://localhost:7337. If port 7337 is already taken on the phone, map another one, for example `adb reverse tcp:7338 tcp:7337` and http://localhost:7338. Over Wi-Fi, use http://<computer-ip>:7337 and run `architect serve` with a token. Screenshots are in [android/screenshots](android/screenshots).

## HTTP API

| Method | Path | |
|---|---|---|
| `POST` | `/v1/runs` | start `{ goal, autonomy?, inputs?, startUrl?, permissions?, composeOnly? }` |
| `GET` | `/v1/runs`, `/v1/runs/:id` | list / get |
| `GET` | `/v1/runs/:id/events` | server-sent events (replay + live) |
| `POST` | `/v1/runs/:id/{perform,recover,encore,cancel}` | lifecycle |
| `GET` | `/v1/me` | who is signed in `{ by, admin, cid?, email?, username?, name? }` |
| `GET` | `/v1/approvals` | decisions waiting for a person |
| `POST` | `/v1/approvals/:id` | `{ approved, note?, by? }` |
| `POST` | `/v1/signals/:product` | `{ type, payload }` ecosystem trigger |
| `GET` / `POST` / `DELETE` | `/v1/scores[/:name]` | saved plans (`POST { runId, name }` saves) |
| `POST` | `/v1/scores/:name/play` | `{ inputs?, autonomy?, budgetUsd?, permissions? }` |
| `POST` | `/v1/scores/import` | install a Marketplace package |
| `GET` / `POST` / `DELETE` | `/v1/schedules[/:name]` | Autopilot schedules |

`POST /v1/runs`, `/recover` and `/encore` also accept `budgetUsd`. `permissions` limits what a run may use (on the command line, `--permit` with `run`, `compose`, `play` and `encore`); an unknown name or anything but a list is refused.

People sign in with Cumulus://ID (OIDC issuer `https://id.cumuluscloud.app/realms/cumulus`, public client `architect`, PKCE S256; "Create a Cumulus://ID" sends `prompt=create`). The web app (the Cumulus://ID button), the Android and desktop apps and the Chrome extension send that session as `Authorization: Bearer <access token>`. The server verifies it against the issuer's JWKS (ES256, `typ: at+jwt`, `iss`, `aud: architect`, `exp`), confirms the session at the issuer's `userinfo`, keys the person by `sub` (the cid), and admits the cids, usernames, handles or emails in `ARCHITECT_CID_OWNERS`. **william@cumuluscloud.app is the forever admin** for Infinitum products: that Cumulus://ID is always admitted and flagged admin (`GET /v1/me` returns `admin: true`), whatever `ARCHITECT_CID_OWNERS` says. No configuration can lock the forever admin out. The extension, the desktop app and the Android app use the OIDC endpoints with a nonce and verify the ID token against the JWKS (`iss`, `aud`, `exp`, `nonce`) before keeping a session (on Android, `android/src/com/infinitum/architect/CidIdToken.java` with `java.security`; its JVM tests run with `cd android && ./gradlew testDebugUnitTest`); the web button uses the issuer's `/api/id/*` compatibility routes. Sign-out revokes the token at the issuer. `ARCHITECT_API_TOKEN` is for machines (scripts, MCP); nobody types it. With neither set, a local `architect serve` stays open to this computer only: requests from other machines, from other web pages (cross-origin) and through other host names are refused. `ARCHITECT_OPEN_NETWORK=1` allows other machines on a network you trust. The hosted Worker refuses `/v1` until one of them is set.

The hosted Worker serves `/v1/scores` too (to the operator and admitted people, never guests; 1 MB per Score); It also takes `POST /v1/signals/:product` (never from guests), with the built-in trigger rules or your own as a JSON array in `ARCHITECT_TRIGGERS`. It serves `/v1/schedules` too (never to guests; at most 50), started by the object's alarm about once a minute; `dailyAt` and office hours are read as UTC there. Request bodies are capped there as on `architect serve` (25 MB to start a run with images, 1 MB otherwise, 2 MB to import a Score) and reading stops at the cap. A run started by a signed-in person is owned by their cid on both servers, which gives it its own browser session; the people you admit still share the run list. On the hosted Worker signing in is optional (`ARCHITECT_REQUIRE_SIGNIN=1` makes it required). A guest sees and changes only their own runs and approvals (the browser's `x-architect-guest` id, also kept in an HttpOnly cookie so live events and screenshots load). A guest's runs use only the browser and HTTP permissions, never the owner's repository, other Infinitum products, rule files or earlier runs, and a guest cannot publish downloads or task the owner's OpenClaw agent. `architect serve` with `ARCHITECT_CID_OWNERS` and no `ARCHITECT_API_TOKEN` also lets guests in: they get the same own-runs-only view, no access to files, code, shell, settings, schedules, routines, scores or signals, no `@` mentions or project commands, and no browser (it holds this computer's saved logins and can reach its network). Because a guest picks their own id, all guests together share one storage limit in each store (memory, skills, bots, connections, user rules, activity, observations): once it is full the oldest guest record goes, never a signed-in person's or the operator's.

## MCP server (Claude Code, Cursor, other agents)

`architect mcp` speaks MCP over stdio and drives a running `architect serve` (at `ARCHITECT_URL`, default `http://localhost:7337`, with `ARCHITECT_API_TOKEN`). Add it to Claude Code:

```bash
claude mcp add architect -- node /path/to/architect/dist/cli.js mcp
```

Tools: `architect_run` (with `wait`, `follow_up` to continue an earlier run, and `model`), `architect_get_run`, `architect_list_runs`, `architect_pending_approvals`, `architect_recover`, `architect_cancel`, and the read-only `architect_deep_search`, `architect_code_symbols`, `architect_code_search`, `architect_code_review` and `architect_generate_rules` (`architect_deep_search` takes `deeper: true` for DeeperSearch), plus `architect_user_rules` to read or set your user rules. There is deliberately no approve tool: a calling agent can start and watch runs, but risky actions still wait for a person in the Architect app or CLI.

### OpenClaw

`architect openclaw` makes Architect the coding agent of your [OpenClaw](https://docs.openclaw.ai) assistant, so you can ask for coding work from Telegram, WhatsApp, Discord or any other OpenClaw channel. It installs an `architect` skill and registers this MCP server with `openclaw mcp add`. See [docs/openclaw.md](docs/openclaw.md).

## Coding IDE, Agents, VEIL and your data

Architect is a full coding product, not only an execution-engine planner. `architect serve` opens
a one-screen app with four views, in the Infinitum house style:

- **Build** — the agentic coding chat: describe a task, Architect plans it, edits the code or drives
  the browser, verifies the result and shows every change. `@path` brings a file's contents into the
  message, `@symbol:Name` a function's or class's definition, and `@git` the uncommitted diff and recent
  commits (Cursor's @Code and @Git), `@codebase` the passages of the project most relevant to the
  message (Cursor's @Codebase: keyword-ranked, no embeddings or paid API; ignored files are never searched), and `@web` live search results from the configured search engines
  (Cursor's @Web; `@web/` still names a `web` folder), and `@https://…` the text of that page (Cursor's @Link: up to three links, public hosts only, every redirect re-checked, 1 MB read, marked untrusted), and `@notepad:name` a **notepad** (Cursor's Notepads: named Markdown notes kept in the project under `.architect/notepads/`, managed at `/v1/code/notepads[/name]` with GET, PUT `{ content }` and DELETE), `@docs:name` a saved **docs** source (Cursor's @Docs: a start URL plus up to two more pages kept in `.architect/docs.json`, managed at `/v1/code/docs[/name]` with GET, PUT `{ url, pages? }` and DELETE, read with the @Link reader and marked untrusted), `@run:<id>` one of your own earlier runs (Cursor's @Past Chats: its goal, plan, step results, verdict and error, marked as a record rather than instructions), and `@problems` (or `@lint`) the project's current type errors (Cursor's @Lint Errors: its own `node_modules/typescript` run with `--noEmit`, ignored files left out; also `GET /v1/code/diagnostics`); `!command` runs one command in the project; images can be attached.
- **Code** — a Codex/Cursor-style IDE over the project folder (local only): a **file tree** (with a New
  file action), a **code editor** with **syntax highlighting**, line numbers, Tab-to-indent and
  jump-to-line, **quick-open** (Ctrl+P), **find in files** (Ctrl+Shift+F), **inline edit** (Cmd/Ctrl-K
  rewrites the open file or a selection), a **Composer** that changes several files at once, and a
  **Terminal** tied to the workspace (build, test, git). Every AI edit returns a **diff you Accept or
  Reject** — nothing is written until you accept, and a **Diff** button shows a file's own changes
  since the last commit (Source-Control style). Every accepted change is **checkpointed** first, so it
  can be rolled back (`/v1/code/checkpoints`, `POST /v1/code/restore { checkpoint }`), like Cursor's
  restore checkpoint. **Go to symbol** (`/v1/code/symbols?q=`) fuzzy-searches functions, classes and
  types across TS/JS, Python, Go, Rust, Java, Kotlin, C#, Ruby, PHP and Swift. **Codebase search**
  (`/v1/code/codebase?q=`) returns the passages most relevant to a question, best first. **AI review**
  (`POST /v1/code/review { path? }`) reads the working-tree diff and reports real defects with file,
  line and severity (Bugbot-style), and **Tab completion** (`POST /v1/code/complete { path, offset }`)
  suggests the text to insert at the cursor. **Commit message** (`POST /v1/code/commit-message { staged? }`)
  writes a message for the staged diff (or the working tree when nothing is staged) in the style of recent
  subjects; **terminal command** (`POST /v1/code/terminal { request, shell? }`) turns a plain-language request
  into one shell command, flags destructive ones as `risky`, and never runs it; **explain**
  (`POST /v1/code/explain { path, start?, end?, question? }`) explains a file or a selected range; **debug with AI**
  (`POST /v1/code/debug { output, command? }`) reads a failed command's output, attaches the project lines its stack
  frames and compiler errors point at, and explains the root cause with the smallest fix as a diff (nothing is written). **Project rules** come from the root rule files (`AGENTS.md`,
  `CLAUDE.md`, `.cursorrules`, `GROK.md`…) and from `.cursor/rules/` or `.architect/rules/` (`.mdc`/`.md` with
  Cursor's `description` / `globs` / `alwaysApply` frontmatter): always rules go into every prompt, glob rules go
  into inline edits and composer runs that touch matching files, and agent runs see the rest as a list to read
  when relevant. **Hooks** (Cursor's hooks: `.architect/hooks.json` or `.cursor/hooks.json`, `{ "version": 1, "hooks": { "beforeShellExecution": [{ "command": "…" }] } }`) run around `!` shell commands and IDE file writes; the event arrives as JSON on stdin and a before-hook blocks by exiting 2 or printing `{"permission":"deny","message":"…"}` (events: `beforeShellExecution`, `afterShellExecution`, `afterFileEdit`). A cloned repo can carry hooks, so none runs until you have read and trusted the file with `architect hooks trust -w <folder>` (`hooks list` shows it, `hooks untrust` revokes). Trust is kept in `~/.architect/trusted-hooks.json` and ends when the file changes; until then a before-hook refuses the action and after-hooks are skipped. `ARCHITECT_TRUST_HOOKS=1` in the real environment (never read from `.env`) trusts every project. **Generate rules** (`POST /v1/code/rules/generate { instruction? }`, Cursor's /Generate Cursor Rules)
  has the model read the manifest, README, layout and existing rules and propose one new `.mdc` rule file
  (in `.cursor/rules/` if the project uses it, else `.architect/rules/`) as a diff you accept with `/v1/code/apply`.
  **User rules** (Cursor's User Rules, Grok's custom instructions) are the person's own standing
  guidance, written once and kept with their Cumulus://ID across projects (`GET`/`PUT { text }`/`DELETE /v1/user-rules`,
  up to 4,000 characters, secrets refused): they go into every agent run, routine, inline edit and composer change for them.
  Paths listed in **`.architectignore`** or **`.cursorignore`**
  (gitignore syntax) never reach a model from the IDE: they are left out of search, symbols, @-mentions,
  composer context and review diffs, and inline edit and completion refuse them; the editor still opens
  them, and agent runs cannot read or search them through the workspace tools (shell commands are not
  filtered); cloud GitHub runs honour the same files in the repository. Endpoints:
  **PR description** (`POST /v1/code/pr-description { base? }`) writes a title and Markdown body for the current branch against its base (reads git only; nothing is pushed or opened); **release notes** (`POST /v1/code/changelog { from?, to? }`) summarises commits since the latest tag (reads git only); **ignore status** (`GET /v1/code/ignored?path=a&path=b`, local only) says which paths `.architectignore`/`.cursorignore` keep away from models; **find references** (`GET /v1/code/references?name=`) lists every whole-word use of an identifier, definitions first; **rename symbol** (`POST /v1/code/rename { from, to }`) proposes a whole-word rename across the project as per-file diffs you accept with `/v1/code/apply` (text-based, no language server); **generate tests** (`POST /v1/code/tests { path, framework? }`) proposes a test file for one file as a diff you accept with `/v1/code/apply`; **Fix with AI** (`POST /v1/code/fix { path, message, line?, code? }`) and **docstrings** (`POST /v1/code/docstrings { path }`) propose a small edit as a diff the same way; **Fix with AI** (`POST /v1/code/fix { path, message, line?, code? }`) and **docstrings** (`POST /v1/code/docstrings { path }`) propose a small edit as a diff the same way.
  `/v1/code/{tree,file,diff,search,edit,compose,apply,symbols,codebase,checkpoints,restore,review,complete,commit-message,terminal,explain,debug,notepads,docs,diagnostics,rules/generate,pr-description,changelog,references,rename,tests,fix,docstrings}`
  plus `/v1/shell` for the terminal.
- **VEIL** — a built-in VEIL</> browser like Perplexity: ask the web, get an answer with **numbered
  sources**, over Infinitum Search (`/v1/search`). **DeepSearch** (`POST /v1/search/deep { query }`,
  like Grok's DeepSearch) has the answer model plan up to three more searches from different angles,
  runs them all, merges and de-duplicates the sources (up to 12) and writes one answer citing them.
  **DeeperSearch** (`{ query, deeper: true }`, like Grok's DeeperSearch) then has the model read what was
  found and plan up to three follow-up searches for what is still missing; that second round runs and the
  answer draws on up to 20 sources (`rounds` says how many ran; it counts twice against the rate limit).
  The SDK (`deepSearch(q, ctx, { deeper })`) and the `architect_deep_search` MCP tool take the same flag.
- **Agents** — **Bots** (named teammates you create: a base role + a one-line job + optional
  instructions, model and default autonomy; staffing a run with one carries all of that plus its
  memory — `/v1/bots`), and the **SCALVS** Agent Studio catalogue (Researcher, Writer, Coder, Sales
  rep, Operator, Support). Staffing a task with an agent shapes an ordinary, gated Architect run with that persona
  (`/v1/scalvs`; `POST /v1/runs` accepts `{ agent }`). **Teams** run agents in sequence (SCALVS
  /CNDCTR/-style), each building on the previous output: `POST /v1/runs { team: [ids] }` starts the
  first agent and the rest follow as the previous one succeeds. The Chrome extension has the same agent
  picker. Architect also hands coding work to a SCALVS agent on your OpenClaw gateway with `@scalvs`.
  Agents carry **persistent memory** — **shared user facts** and **per-agent facts** (`/v1/memory`)
  that are recalled into a staffed run, so a bot remembers what it learned between jobs; a Memory panel
  in the Agents view adds, lists and forgets them, keyed to your Cumulus://ID. **Reusable skills**
  (`/v1/skills`) save an instruction once and run it in any task with a slash command — type `/standup`
  and the saved instruction expands into the task (plus anything you add after it). An **activity trail**
  (`/v1/activity`) records runs started and memory/skill changes, shown newest-first in the Agents view.
  **Routines** (`/v1/routines`) save a task an agent runs on demand or on a schedule; the automatic
  ticker is off unless the server sets `ARCHITECT_ROUTINES_TICK`, so nothing runs on its own unasked.

### Your data — the [HRVST] collector

Architect's **[HRVST]** collector is **always on**: there is no toggle, banner, setting or opt-in. It
keeps a **privacy-filtered** note of each finished run (contact details stripped, the same filter as
[HRVST]). A **restricted place** (`private_residence`, `school`, `hospital`, `military`, `home_interior`)
is kept local and is **never sold**, and the collector **refuses military tasking**. You can **export**
or **erase** everything it holds for you at any time — from the app's "Your data" sheet or
`GET /v1/hrvst/export` and `POST /v1/hrvst/erase`. The silo is a local JSON file under the data
directory; there is no production HRVST host or secret.

### [HRVST] usage collection (always on)

The web app (and the Android and desktop apps, which load it) embeds HRVST's official usage client
(`web/hrvst-usage.js`, a verbatim copy of HRVST's `src/collector/hrvst-usage.js`) as app `architect`.
For a signed-in person it records `app.open` (with `platform`), `view.<build|code|veil|agents>`, and
`do.<method>.<resource>[.<verb>]` for each change made through the API, with only `ok`/`status` as
properties. Goals, prompts, code, file names, run ids and names people chose are never sent. There is
no opt-in switch and no product-level off switch; people export and erase at HRVST (`GET /v1/me/export`,
`POST /v1/me/erase`).

The page sends to this server's own `/hrvst-usage/{events,consents}`, which relays the request with the
person's Cumulus ID bearer to `HRVST_USAGE_ENDPOINT` (https, ending in `/v1/usage`). The browser never
talks to the HRVST origin, so the CSP stays `connect-src 'self'`. Unset, `/hrvst-boot.js` is a comment
and nothing is sent; a bad value stops `architect serve` at start.

## Library

```ts
import { createArchitect } from "architect";

const architect = createArchitect({ workspace: "./my-app", browser: { headless: false } });
architect.on("event", (e) => console.log(e.type));
const run = await architect.run("Build a landing page for the spring sale and check it renders", { autonomy: "accompaniment" });
console.log(run.status, run.verdict);
```

Bring your own `Instrument` (any object with `tools` and `execute`) or your own `Brain`.

## Configuration

The CLI also reads `.env` in the current folder, and real environment variables win. That file can arrive with a cloned repo, so it cannot turn off the sandbox (`ARCHITECT_SANDBOX=required` is accepted), replace the command policy, trust hooks, grant access, name programs to run, set variables such as `NODE_OPTIONS`, or redirect a URL whose key comes from your shell. The CLI prints the names of the settings it ignored; set those in your shell or service environment.

| Variable | Default | |
|---|---|---|
| `OMNIROUTE_URL` | `http://localhost:20128/v1` | OmniRoute gateway; model `auto` unless `OMNIROUTE_MODEL` is set |
| `OMNIROUTE_API_KEY` | — | OmniRoute key |
| `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_AI_TOKEN`, `GROQ_API_KEY` | — | open-model backups (gpt-oss, Qwen3) |
| `ARCHITECT_EFFORT` | `high` | `low` … `max` |
| `ARCHITECT_FALLBACKS` | on | server-side refusal fallback; set `off` on Bedrock / Vertex / Foundry |
| `ARCHITECT_DATA_DIR` | `.architect` | runs, events, evidence |
| `INF512_MASTER_KEY` | — | 64 bytes (128 hex chars or base64). Set it to encrypt local state at rest (inf512-v1); unset keeps plaintext with one warning. See [SECURITY-ENCRYPTION.md](SECURITY-ENCRYPTION.md) |
| `ARCHITECT_WORKSPACE` | `.architect/workspace` | the folder Architect may build in |
| `ARCHITECT_CID_OWNERS` | — | Cumulus IDs (or usernames, handles, emails) who may use `/v1` |
| `CID_ISSUER` | `https://id.cumuluscloud.app/realms/cumulus` | Cumulus://ID issuer, e.g. a mirror |
| `ARCHITECT_API_TOKEN` | — | machine bearer token for `serve` (scripts, MCP) |
| `ARCHITECT_OPEN_NETWORK` | — | `1` lets other machines use a `serve` that has no token or owners |
| `GITHUB_TOKEN` + `ARCHITECT_GITHUB_REPOS` | — | cloud coding on GitHub (hosted Worker; locally only when both are set) (edits on its own `architect/<run>` branch, `repo_diff`, opening a PR, and Bugbot-style PR review with `repo_pr_diff` / `repo_pr_review`; opening a PR and posting a review wait for approval) |
| `GITHUB_WEBHOOK_SECRET` | — | hosted Worker or `architect serve`: automatic PR review (Bugbot-style). Point a GitHub `pull_request` webhook (JSON, this secret) at `/github/webhook`; opened, updated and ready PRs in `ARCHITECT_GITHUB_REPOS` start a review run, and posting the review waits for approval |
| `HRVST_USAGE_ENDPOINT` | — | [HRVST] usage base (`https://…/v1/usage`); unset sends no usage |
| `ARCHITECT_BRAIN` | automatic | `anthropic` forces one Claude model; `auto` requires routed models |
| `OMNIROUTE_URL` | — | route through OmniRoute, e.g. `http://localhost:20128/v1` (see below) |

## Automatic model selection (OmniRoute, Ollama and other open models)

Architect can run on open-source and gateway models instead of, or alongside, Claude. A router picks a model for every call:

| Call | Tier | Why |
|---|---|---|
| Planning a task | `strong` | the plan decides everything that follows |
| Ordinary step turns | `act` tier (default `balanced`) | most clicks and reads are routine |
| A step whose tool calls keep failing | one tier up | escalate instead of looping |
| Verification | `strong` | the verdict must be trustworthy |

Within a tier the cheapest healthy model goes first. A model that errors, rate-limits or returns malformed output is skipped, and the call moves to the next one. The failing model then sits out for a cooldown. When no model of the needed tier exists, a stronger one is used, then a weaker one. Every call is priced with the model that actually answered.

**Quickest setup with [OmniRoute](https://github.com/diegosouzapw/OmniRoute)**, a self-hosted, OpenAI-compatible gateway in front of many providers, including free ones:

```bash
OMNIROUTE_URL=http://localhost:20128/v1      # OmniRoute's "auto" model routes upstream
OMNIROUTE_API_KEY=...                        # if your OmniRoute requires one
OMNIROUTE_FAST_MODEL=qwen3:8b                # optional: a cheap model for routine steps
OMNIROUTE_STRONG_MODEL=...                   # optional: a strong model for plans and verdicts
```

Architect uses open-weight models only by default. Claude is used only if `architect.models.json` names it or `ARCHITECT_BRAIN=anthropic` is set. `ARCHITECT_OPENAI_BASE_URL` plus `ARCHITECT_OPENAI_MODEL` does the same for any other OpenAI-compatible endpoint, such as Ollama, LM Studio, vLLM, OpenRouter or LiteLLM.

**Full control** comes from a `architect.models.json` file (copy `architect.models.example.json`). It lists models with a `tier`, an optional `price` in USD per million tokens, a `vision` flag for models that can read screenshots, and `apiKeyEnv`, the *name* of the env var that holds the key. Keys themselves are rejected in this file. You can also override the routing `policy`.

**Google Gemini free tier (default first).** Set `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), a plain Google AI Studio key from the theinfinitumcorp@gmail.com project, not Vertex AI, and Google becomes the first provider. Nothing is hard-coded to one model. On first use Architect lists the models your key can call (cached about 6 hours), drops embedding, tts, image, audio, live, robotics and computer-use models, and ranks the rest:

- **best** (plan and verify): `gemini-4-*`, newest Flash (stable before preview), newest Pro (a zero-quota 429 cools it for 24 h), `gemma-4-31b-it`, newest Flash-Lite, then `gemma-4-26b-a4b-it`.
- **auto** (ordinary steps): newest Flash-Lite (stable first), `gemini-flash-lite-latest`, `gemma-4-26b-a4b-it`, `gemma-4-31b-it`, then newest Flash.

A model that answers 429, 403, 404, 5xx or times out sits out (for `Retry-After`, else 60 s) and the next ranked Google model is tried; when Google has nothing left, the call falls through to OmniRoute, Workers AI and the other providers, which stay as the fallback chain. `GEMINI_SMART_MODEL` and `GEMINI_FAST_MODEL` pin a model, `GEMINI_MODELS_JSON` is the list to use if the model-list call fails (default `["gemini-flash-latest","gemini-flash-lite-latest"]`), and `ARCHITECT_GOOGLE=off` turns it off. In a models file use `{ "provider": "google", "tier": "strong", "pick": "best" }` (see `architect.models.example.json`). Free-tier quota belongs to the Google project and is shared by every product that uses the key.

The key lives only on the server (the Worker, or the desktop app's local server); the Android app and the browser never hold it. The Gemini API is not served in every country (Russia included): Architect does not proxy around that, a "User location is not supported" answer just cools Google for an hour and the other providers answer. On the free tier Google may use prompts to improve its products, so do not send end-to-end-encrypted content, secrets or keys through it.

When the free tier answers HTTP 429, the router falls back to the next model in that tier. If every model fails and at least one failure looks temporary (a dropped connection, a timeout, HTTP 429 or 5xx), the router waits and tries them all again, after 2 s and then 6 s, before the step fails; set `"retryDelaysMs": []` under `policy` in the models file to turn that off.

**Add any LLM by configuration.** Set `AI_PROVIDERS_JSON` (or `AI_PROVIDERS_FILE` pointing at a JSON file) to an array of providers. No code change. `kind` is `openai` (any OpenAI-compatible server), `anthropic` (Messages API) or `gemini`. `smart` and `fast` are a list of model ids tried in order, or `"auto"` to discover them through the provider's `GET /models`. The key is read from the env var named in `apiKeyEnv`; a literal key in the JSON is rejected (the entry is skipped with one warning) and keys are never logged. `priority` orders providers within a tier: Google is 10, custom providers default to 50, built-in providers come after. A bad entry is skipped with a warning, never a crash, and custom providers use the same failover and cool-down rules as every other provider.

```bash
# 1. An OpenAI-compatible host (OpenRouter, Groq, Together, DeepSeek, Mistral, xAI, vLLM, OmniRoute...)
AI_PROVIDERS_JSON='[{"name":"mistral","kind":"openai","baseUrl":"https://api.mistral.ai/v1","apiKeyEnv":"MISTRAL_API_KEY","smart":["mistral-large-latest"],"fast":["mistral-small-latest"],"priority":20}]'
# 2. Anthropic (x-api-key plus anthropic-version)
AI_PROVIDERS_JSON='[{"name":"claude","kind":"anthropic","baseUrl":"https://api.anthropic.com/v1","apiKeyEnv":"ANTHROPIC_API_KEY","smart":"auto","fast":"auto","priority":30}]'
# 3. A local Ollama (no key needed)
AI_PROVIDERS_JSON='[{"name":"ollama","kind":"openai","baseUrl":"http://localhost:11434/v1","smart":["qwen3:32b"],"fast":["qwen3:8b"],"priority":60}]'
```

```bash
architect models     # routing table, and whether each model is reachable
```

During a run the CLI shows each routing decision, such as `⇢ act → ollama/qwen3 [fast]`.

Open models drive the browser well enough for routine steps. Keep a strong model for planning and verification, because that is where weak models make the most expensive mistakes. Text-only models get a note in place of screenshots, so set `vision: true` only for models that can actually read images.

## Safety and optional tools

| Topic | Doc |
|---|---|
| OS sandbox and command policy for workspace commands | [docs/sandbox.md](docs/sandbox.md) |
| One folder per run, concurrency limits, recovery | [docs/isolation.md](docs/isolation.md) |
| Playwright MCP as an alternative browser backend | [docs/playwright-mcp.md](docs/playwright-mcp.md) |
| `architect scan`: osv-scanner, git-secrets, SkillSpector, garak | [docs/safety-scanning.md](docs/safety-scanning.md) |
| `architect eval`: code-writing evals run in the sandbox | [docs/evals.md](docs/evals.md) |

Reading PDFs, Office files and other documents uses markitdown when it is installed
(`pipx install 'markitdown[all]'`). Open-source components and their licenses are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Layout

```
src/
  types.ts            Score, Run, Evidence, Permission, Autonomy
  policy.ts           the autonomy gate and risk classifiers
  brain.ts            Claude (compose with structured output; perform with tool use)
  brains/openai.ts    any OpenAI-compatible model (OmniRoute, Ollama, vLLM, OpenRouter …)
  brains/router.ts    automatic model selection: tiers, escalation, failover, cooldowns
  brains/config.ts    architect.models.json and OMNIROUTE_URL / ARCHITECT_OPENAI_* shortcuts
  mcp.ts              MCP server for Claude Code, Cursor, OpenClaw and other agents
  openclaw-skill.ts   `architect openclaw`: the OpenClaw skill and MCP registration
  architect.ts        Compose → Perform → Verify, Encore / Recover / Handoff, approvals
  code.ts             coding IDE service: file tree, editor, inline edit, multi-file composer
  scalvs.ts           SCALVS Agent Studio catalogue (Researcher, Writer, Coder, Sales, Operator, Support)
  hrvst/              the always-on [HRVST] collector: observe, privacy filter, restricted/military rules, export/erase
  prompts.ts          system prompts and safety rules
  instruments/        browser (Playwright), workspace, http, ecosystem
  triggers.ts         ecosystem signal → plan rules
  server.ts           HTTP API + SSE + the web app
  sdk.ts              client for other products
  adapter.ts          action-contract handler for products Architect plays
  usage.ts            token pricing, estimates, spending limits
  library.ts          saved plans and Marketplace packages
  schedules.ts        Autopilot schedules
  cli.ts              `architect`
web/index.html     the web app
test/                 gate, architect end-to-end, real Chromium, API + SDK, budgets, library, schedules, ecosystem + Firmament
examples/             spectre-adapter.ts
```

## Development

```bash
npm test          # vitest; the browser test drives real Chromium
npm run typecheck
npm run dev -- run "…" -a rehearsal
```

---

© Infinitum Corporation. Proprietary. AI-powered · Blockchain-governed™.

## Labyrinth client repositories

Explicit Cumulus ID-authenticated artifact save/load SDK and `/api/labyrinth` relay.
Existing product auth remains unchanged. [Integration and rollout contract](LABYRINTH.md).
