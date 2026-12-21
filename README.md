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
  `examples/pb-query` (the SDK examples on the real SDK with stubbed requests, the hook examples on an app double), compiles
  the consumer fixtures and every pb-query type test that backs the data API matrix against the packed declarations under four
  option sets (`exactOptionalPropertyTypes` off and on, `Bundler` and `NodeNext`), imports every public entry, bundles the JSVM example with esbuild and asserts that the bundle
  contains no codegen, CLI, Node built-in or ESLint code, and lints the sample hook with `pb-eslint`'s
  `configs.recommended` and `configs.jsvm` without `pb-query` installed. A project with both tarballs then
  uninstalls one package and reruns the other's checks.
- **Integration suite** (`tests/integration`) downloads PocketBase 0.40.6 from the GitHub release for the current
  platform, verifies its pinned sha256 and caches it under `~/.cache/pb-query/pocketbase/0.40.6` (set
  `POCKETBASE_BIN` to use an existing binary). Each suite starts a server in a fresh temp directory with a
  test-only virtual schema and fixed throwaway credentials, then stops it and removes the directory. Hook fixtures
  are bundled with esbuild (CJS, ES2015) and Vite (CJS, ES2017) and executed inside the server.

- **Support matrices**: [`tests/data-api-coverage`](tests/data-api-coverage/REPORT.md) gives every filter construct, method, overload and
  option of the PocketBase data API an ID with its tests and status, and [`tests/sqlite-coverage`](tests/sqlite-coverage/REPORT.md) does
  so for SQLite. Their checks run with the unit tests.

Moving from native PocketBase calls: [porting guide](packages/pb-query/docs/porting-from-native.md).

## Supported versions

Only versions that the test suites actually ran against are listed.

| Component | Verified version |
| --- | --- |
| PocketBase server | 0.40.6 |
| PocketBase JS SDK (`pocketbase` npm package) | 0.29.0; with 0.28.1 only the types of `createAuth`, and `authWithOAuth2` and `authRefresh` without a server |
| TypeScript | 6.0.3 |
| ESLint | 10.16.0 |
| typescript-eslint / `@typescript-eslint/parser` | 8.75.0 |
| Node.js (tests, CLI, packaging check) | 24.22.1 |
| esbuild (JSVM bundling) | 0.28.2 (CJS, target ES2015) |
| Vite (JSVM bundling) | 8.4.2 (CJS, target ES2017) |

The PocketBase server and the JS SDK are versioned separately; the SDK version says nothing about server support.

## Not verified

- PocketBase server versions other than 0.40.6, and JS SDK versions other than 0.29.0 beyond the 0.28.1 checks above.
- OAuth2 with external providers other than Google. Sign-in and refresh with Google ran once by hand in Chrome on 2026-12-21; the automated
  tests use a local OpenID Connect test provider.
- The two consumer projects themselves. Isolated copies of both were ported and pass their own checks, see the REQ-01 to REQ-08 rows of
  [docs/consumer-compat-traceability.md](docs/consumer-compat-traceability.md); the originals were not changed or deployed.
- TypeScript below 6, ESLint below 10, Node.js versions other than 24.22.1, and Bun or Deno.
- Operating systems other than macOS on arm64 (darwin_amd64, linux_amd64 and linux_arm64 binaries are pinned but the
  suites were not run there; Windows is not supported by the integration harness).
- The SDK adapter in browsers, except `authWithOAuth2` and `authRefresh` (the rest was run from Node.js only), and pb-query from CommonJS consumers (pb-query ships
  ESM only; JSVM use goes through a consumer bundle).
- Bundlers or targets other than the two JSVM build paths above; JavaScript built-ins beyond those the bundled
  fixtures exercise in goja.
- Memory use of the calls added after pb-query 0.6.0, and their speed on other machines. [tests/perf/RESULTS.md](tests/perf/RESULTS.md) has
  their times on one Apple M5 (`data-api-reviewed`).
