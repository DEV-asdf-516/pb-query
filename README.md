# pb-query and pb-eslint

Two independent libraries for [PocketBase](https://pocketbase.io) projects:

| Package | What it is | README |
| --- | --- | --- |
| `pb-query` | Schema-driven, type-safe query DSL for the PocketBase Record API (JS SDK and JSVM) and server-side SQLite through dbx. | [packages/pb-query](packages/pb-query/README.md) |
| `pb-eslint` | ESLint plugin for PocketBase JSVM runtime constraints and query safety. | [packages/pb-eslint](packages/pb-eslint/README.md) |

Each package is installed, used and versioned on its own. Neither depends on the other at runtime, and removing one
leaves the other working (checked by the packaging check below).

```sh
npm install pb-query          # query DSL, adapters and the pb-query codegen CLI
npm install -D pb-eslint      # ESLint plugin (needs eslint 10 as a peer)
```

Runnable consumer examples live in [`examples/`](examples): `examples/pb-query` (generated schema, SDK queries,
JSVM hook code, offline compilation) and `examples/pb-eslint` (flat config and a sample hook file).

## Repository layout

- `packages/pb-query`, `packages/pb-eslint`: the two packages.
- `tests/integration`: suites that run against a real PocketBase server (see below).
- `tests/package`: packaging check that installs the packed tarballs into fresh projects.
- `examples/`: consumer sources used by the packaging check.

## Verification

npm is the only package manager; `package-lock.json` pins every tool version.

```sh
npm install
npm test        # typecheck, unit/type tests, build, packaging check, integration suite (stops at the first failure)
npm run lint    # ESLint over the repository, zero warnings allowed
```

- **Unit and type tests** (Vitest plus `tsc`) never start a server or touch the network.
- **Packaging check** (`tests/package/check.mjs`) runs `npm pack` for both packages and installs each tarball alone
  into fresh projects under the OS temp directory, with `typescript`, `esbuild` and `eslint` from the npm registry
  (network access needed). There it runs the `pb-query` CLI `generate` and `check`, typechecks and runs
  `examples/pb-query`, imports every public entry, bundles the JSVM example with esbuild and asserts that the bundle
  contains no codegen, CLI, Node built-in or ESLint code, and lints the sample hook with `pb-eslint`'s
  `configs.recommended` and `configs.jsvm` without `pb-query` installed. A project with both tarballs then
  uninstalls one package and reruns the other's checks.
- **Integration suite** (`tests/integration`) downloads PocketBase 0.40.6 from the GitHub release for the current
  platform, verifies its pinned sha256 and caches it under `~/.cache/pb-query/pocketbase/0.40.6` (set
  `POCKETBASE_BIN` to use an existing binary). Each suite starts a server in a fresh temp directory with a
  test-only virtual schema and fixed throwaway credentials, then stops it and removes the directory. Hook fixtures
  are bundled with esbuild (CJS, ES2015) and Vite (CJS, ES2017) and executed inside the server.

## Supported versions

Only versions that the test suites actually ran against are listed.

| Component | Verified version |
| --- | --- |
| PocketBase server | 0.40.6 |
| PocketBase JS SDK (`pocketbase` npm package) | 0.29.0 |
| TypeScript | 6.0.3 |
| ESLint | 10.16.0 |
| typescript-eslint / `@typescript-eslint/parser` | 8.75.0 |
| Node.js (tests, CLI, packaging check) | 24.22.1 |
| esbuild (JSVM bundling) | 0.28.2 (CJS, target ES2015) |
| Vite (JSVM bundling) | 8.4.2 (CJS, target ES2017) |

The PocketBase server and the JS SDK are versioned separately; the SDK version says nothing about server support.

## Not verified

- PocketBase server versions other than 0.40.6, and JS SDK versions other than 0.29.0.
- TypeScript below 6, ESLint below 10, Node.js versions other than 24.22.1, and Bun or Deno.
- Operating systems other than macOS on arm64 (darwin_amd64, linux_amd64 and linux_arm64 binaries are pinned but the
  suites were not run there; Windows is not supported by the integration harness).
- The SDK adapter in browsers (it was run from Node.js only) and pb-query from CommonJS consumers (pb-query ships
  ESM only; JSVM use goes through a consumer bundle).
- Bundlers or targets other than the two JSVM build paths above; JavaScript built-ins beyond those the bundled
  fixtures exercise in goja.
- Performance: query plans of compiled SQL were compared with equivalent hand-written dbx builder queries with
  `EXPLAIN QUERY PLAN`, but no speed or memory measurements were made, so no performance benefit is claimed.
