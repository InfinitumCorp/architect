# ODIN integration

ARCHITECT MIL is the Decide layer. ODIN may submit a plan and may collect orders a commander has released. ODIN does not approve tasks, and a status it sends back does not move a task.

## Inbound, on the MIL server

All of these routes except `GET /v1/health` require `Authorization: Bearer <ARCHITECT_MIL_TOKEN>`.

| Method | Path | Effect |
|---|---|---|
| `POST` | `/v1/odin/plans` | Accept `{ "odin": "decide", "version": 1, "plan": { ... } }`. The plan is checked by the same gate as a local plan. |
| `GET` | `/v1/odin/orders` | Tasks a commander has released and not revoked. |
| `POST` | `/v1/odin/reports` | `{ "taskId", "status" }`. Stored as a note. Phase unchanged. |
| `POST` | `/v1/odin/push` | `{ "taskId" }`. Deliver that released task to ODIN. Requires `ODIN_BASE_URL`. |
| `POST` | `/v1/odin/sync` | `{ "taskId" }`. Tell ODIN the current commander-accepted phase. |

A plan body is the same shape as `examples/plan.example.json`. Unknown fields are rejected. `receivedAt` is stamped by MIL.

## Outbound, MIL calling ODIN

`ODIN_BASE_URL` is an origin: `https://odin.example`, or `http://127.0.0.1:port` in tests. A path, query, fragment or userinfo in the URL is refused, so a token cannot be smuggled into the URL. Redirects are not followed.

`ODIN_TOKEN` is sent as a bearer token and is never written to the ledger or the audit.

| Method | Path on ODIN | Body |
|---|---|---|
| `GET` | `/architect-mil/v1/plans` | Response `{ "plans": [ envelope, ... ] }` |
| `POST` | `/architect-mil/v1/orders` | An order. Response `{ "odinRef": "<id>" }`. |
| `POST` | `/architect-mil/v1/status` | The commander-accepted phase. |

An order contains the task id, plan id, asset class (`person`, `aircraft` or `system`), assignee, effect, summary, instruction, constraints, and the commander, time and authority of the release decision. It has no weapons fields.

`odinRef` is an id. A second push of a task that already has a reference does not call ODIN again. ODIN should treat `taskId` as idempotent, because a crash after ODIN accepts the order and before the ledger rename can cause one repeat.

`odin sync` is how a revocation reaches ODIN after a task was released. A task that was revoked before release was never an order, and sync refuses it.

## Failure

If ODIN does not answer, redirects, or returns a non-2xx status, the task is unchanged. The refusal is audited with a fixed reason. The token and the response body are not copied into the audit.
