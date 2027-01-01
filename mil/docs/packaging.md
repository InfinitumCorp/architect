# Packaging

`conductor-mil` is a private package so `npm publish` will not send it to the public registry. The shippable artifact is a tarball from this directory.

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

It does not contain `src/`, `test/`, `node_modules/` or the commercial Conductor tree. `package.json` declares no runtime dependencies. Node.js 20 or newer is supplied by the accredited host.

Install on that host with:

```bash
npm install --omit=dev ./conductor-mil-0.1.0.tgz
```

Then run `conductor-mil` from `node_modules/.bin`, or `node node_modules/conductor-mil/dist/cli.js`.

Configuration is environment and files, not flags baked into the package:

| Name | Purpose |
|---|---|
| `CONDUCTOR_MIL_DATA` | Directory for `ledger.json` |
| `CONDUCTOR_MIL_ROSTER` | Commander roster |
| `CONDUCTOR_MIL_TOKEN` | Bearer token for the HTTP API |
| `ODIN_BASE_URL` | ODIN origin |
| `ODIN_TOKEN` | Bearer token for ODIN |

Do not commit those values. `.env` files are ignored by the repository.

The HTTP server defaults to `127.0.0.1`. An accredited deployment that must listen on another interface passes `--host` and terminates its own access control in front of the process. This package does not ship TLS certificates or hostnames.
