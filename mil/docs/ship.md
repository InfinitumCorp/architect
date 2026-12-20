# Ship checklist

Edition: `architect-mil` 0.1.0, ODIN Decide layer, Apache-2.0.

## In this repository

- [x] Separate package under `mil/`. The commercial server, web app, extension, desktop shell and Android client do not import it.
- [x] Approved plan → tasks for people, aircraft and systems.
- [x] Commander decision on every transition, roster roles, no bypass flag.
- [x] Weapons-employment text and effects are refused.
- [x] ODIN inbound envelopes and outbound orders, with release required before an order exists.
- [x] Field reports do not change phase.
- [x] Hash-chained ledger, verified on open, tamper refused.
- [x] CLI, loopback HTTP API, example plan and roster.
- [x] `npm test`, `npm run typecheck`, `npm run build`, `npm pack`.
- [x] No runtime dependencies. No GPL or AGPL. No secrets in the tree.

## Still the operator's, on accredited infrastructure

- [ ] Install the tarball on the accredited host and point `--data` at its local disk.
- [ ] Install a real commander roster and bind those ids to the accredited identity provider. This package checks the roster; it does not speak to a PKI.
- [ ] Set `ARCHITECT_MIL_TOKEN`, `ODIN_BASE_URL` and `ODIN_TOKEN` in the host environment.
- [ ] Confirm ODIN implements `GET /architect-mil/v1/plans`, `POST /architect-mil/v1/orders` and `POST /architect-mil/v1/status`, and treats `taskId` as idempotent.
- [ ] Put TLS and network policy in front of any non-loopback bind.
- [ ] Do not merge this package into the commercial Architect build.
