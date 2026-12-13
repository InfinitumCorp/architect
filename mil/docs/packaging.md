# Packaging

`architect-mil` is a private package so `npm publish` will not send it to the public registry. The shippable artifact is a tarball from this directory.

```bash
cd mil
npm ci
npm test
npm run typecheck
npm run build
npm pack --dry-run
npm pack
```

The tarball contains:

- `dist/` — compiled JavaScript, declarations and source maps
- `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md`
- `docs/` and `examples/`

It does not contain `src/`, `test/`, `node_modules/` or the commercial Architect tree. `package.json` declares no runtime dependencies. Node.js 20 or newer is supplied by the accredited host.

Install on that host with:

```bash
npm install --omit=dev ./architect-mil-0.1.0.tgz
```

Then run `architect-mil` from `node_modules/.bin`, or `node node_modules/architect-mil/dist/cli.js`.

Configuration is environment and files, not flags baked into the package:

| Name | Purpose |
|---|---|
| `ARCHITECT_MIL_DATA` | Directory for `ledger.json` |
| `ARCHITECT_MIL_ROSTER` | Commander roster |
| `ARCHITECT_MIL_TOKEN` | Bearer token for the HTTP API |
| `ODIN_BASE_URL` | ODIN origin |
| `ODIN_TOKEN` | Bearer token for ODIN |

Do not commit those values. `.env` files are ignored by the repository.

The HTTP server defaults to `127.0.0.1`. An accredited deployment that must listen on another interface passes `--host` and terminates its own access control in front of the process. This package does not ship TLS certificates or hostnames.
