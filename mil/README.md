# :\ARCHITECT\ MIL

ODIN Decide layer. Apache-2.0. This package is separate from the commercial Architect product: the commercial server, web app and Android client do not import it.

ARCHITECT MIL takes a plan a commander has already approved and turns it into tasks for **people**, **aircraft** and **systems**. Every later step needs its own commander decision. A task is not an order until a commander releases it, and ODIN is not shown anything before that release.

This edition assigns tasks. It does not task weapons employment, and it has no switch that skips commander approval.

## Approval

A commander is an id on a roster file the operator installs. The roster is not a secret store; binding those ids to an accredited identity provider is the host's job. MIL fails closed when the id is missing or lacks the role for that step.

| Step | Who | What changes |
|---|---|---|
| Accept plan | The commander named on the plan, holding `approve` | The plan is stored. No task is issued. |
| Decompose | `approve` | One draft task per line. Drafts are not orders. |
| Submit | `approve` | `drafted` → `pending_approval` |
| Approve | `approve` | `pending_approval` → `approved`, or `denied` |
| Release | `release` | `approved` → `released`. This is the order. |
| Acknowledge | `record` | `released` → `acknowledged` |
| Report | `record` | `acknowledged` → `reported` |
| Close | `close` | `reported` → `closed` |
| Revoke | `revoke` | Pulls back an approved or issued task. |

`command` holds every role. The system id `architect-mil` cannot be a commander. One decision cannot be reused for the next step.

A note from ODIN (`POST /v1/odin/reports`) is written on the task and does not change its phase. A commander still has to accept that report.

See [docs/approval-gates.md](docs/approval-gates.md).

## Run

Node.js 20 or newer.

```bash
cd mil
npm ci
npm test
npm run build
node dist/cli.js roster check --roster examples/roster.example.json
node dist/cli.js plan accept --data /var/lib/architect-mil --roster /etc/architect-mil/roster.json --file plan.json
node dist/cli.js serve --data /var/lib/architect-mil --roster /etc/architect-mil/roster.json
```

`serve` listens on `127.0.0.1:7347` unless `--host` and `--port` say otherwise. `ARCHITECT_MIL_TOKEN` must be at least 16 characters. It is read from the environment and is not written to the ledger.

## ODIN

Set `ODIN_BASE_URL` to an `https` origin (or `http` on localhost for a test) and `ODIN_TOKEN` to a token of at least 16 characters. Neither value is stored in the ledger.

```bash
node dist/cli.js odin pull --data /var/lib/architect-mil --roster /etc/architect-mil/roster.json
node dist/cli.js odin push --data /var/lib/architect-mil --task plan.example.1::line.aircraft
node dist/cli.js odin sync --data /var/lib/architect-mil --task plan.example.1::line.aircraft
```

`odin push` refuses a task a commander has not released. ODIN must treat `taskId` as an idempotency key. See [docs/odin.md](docs/odin.md).

## Ledger

Plans, tasks and the hash-chained audit live in one file, `<data>/ledger.json`, replaced by rename. On open, MIL recomputes the chain and checks that every task phase is the one its commander decisions produced. A tampered file is refused. One process should own the directory.

```bash
node dist/cli.js audit verify --data /var/lib/architect-mil
```

## Package

The tarball is built with `npm pack` from this directory. It contains `dist/`, this README, the license, notices, docs and examples. It does not contain the commercial product. See [docs/packaging.md](docs/packaging.md) and [docs/ship.md](docs/ship.md).
