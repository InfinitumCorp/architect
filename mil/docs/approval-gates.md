# Commander approval gates

ARCHITECT MIL does not issue work on its own. A plan is accepted only when it already carries a commander approval, and that commander is on the installed roster with the `approve` role (or `command`). Decomposition and every later phase change are separate decisions. There is no standing approval and no environment flag that turns the gate off.

## Roster

`roster.json`:

```json
{
  "commanders": [
    { "id": "cdr.example", "name": "Example Commander", "roles": ["command"] }
  ]
}
```

Roles are `command`, `approve`, `release`, `record`, `close` and `revoke`. An id that is not listed, or that does not hold the role for the step, is refused and the refusal is appended to the audit. The task does not move.

The id `architect-mil` is reserved for the system and is rejected both as a roster entry and as a decision.

Restart the process to load a new roster. Decisions already recorded stay valid; the roster is not rewritten into history.

## Transitions

```
drafted → pending_approval → approved → released → acknowledged → reported → closed
                          ↘ denied
                 approved, released, acknowledged, reported → revoked
```

`revoked`, `denied` and `closed` have no onward step. Release is the first phase ODIN is allowed to see. `GET /v1/orders` and `GET /v1/odin/orders` return only `released`, `acknowledged`, `reported` and `closed` tasks.

Each decision carries its own id, commander id, authority reference, statement and UTC timestamp. Reusing a decision id is refused, so one signature cannot be played for two steps.

## What is refused in the text

Summaries, instructions, objectives, constraints and commander statements are refused when they ask for weapons employment (weapons employment, a fire mission, munitions, a kinetic strike, target engagement, weapons release) or ask to skip the gate (skip approval, without a commander, auto-approve, bypass the gate, standing approval).

Aircraft and system tasks are ordinary tasks. A movement, sustainment, communications, information, support or protection effect is valid. The effect field has no weapons value.

## Field reports

`POST /v1/odin/reports` with `{ "taskId", "status" }` stores the note on a task that has already been released. The phase stays where the last commander decision put it. Moving to `acknowledged` or `reported` is still a commander step.

## Audit

Every accepted decision and every refusal is a record in the hash chain. `audit verify` recomputes each hash from the previous hash and the canonical record. It also checks that the stored phase is exactly the phase those decisions reached, and that a task's text still matches the plan line it came from. Editing a phase in the file without a matching decision makes the ledger refuse to open.
