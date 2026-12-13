# Third-party notices

`architect-mil` runtime code is first-party and licensed under the Apache License, Version 2.0. The packed tarball has no runtime dependencies.

Development tools, which are not included in the tarball:

| Package | License |
|---|---|
| TypeScript | Apache-2.0 |
| Vitest and its MIT dependencies | MIT |
| `@types/node` | MIT |
| lightningcss (transitive, tests only) | MPL-2.0 |

MPL-2.0 is a file-level license used by a test-runner dependency. It is not GPL or AGPL, and it is not shipped in `dist/`.

The operator supplies Node.js, which is licensed under the MIT license. This package does not vendor Node.
