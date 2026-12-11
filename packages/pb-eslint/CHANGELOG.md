# Changelog

## Unreleased

### Added

- `db` and `records` of `createContext` (`pb-query/jsvm`) are pb-query adapters, through `const` aliases and
  destructuring, and with type information on function parameters typed `JsvmContext`, destructured ones
  (`({ db }: JsvmContext) => ...`) included. `no-query-in-loop`, `no-unbounded-query` and `layer-boundaries` report them
  like `createDbx` and `createRecords`.
- `no-global-app-in-transaction` reports a `pb-query/jsvm` context or adapter (`createContext`, `createDbx`, `createRecords`,
  `createRecordSql`) that was created outside the `runInTransaction` callback and is used inside it, and `execute()` and
  `fetch*()` of a query built outside. Its `.query`, `compile()` and use as a union member are allowed. Code that
  already did this with `createDbx` or `createRecords` gets new reports.

## 0.2.0

### Added

- Function-parameter receivers (L1): with type information, parameters typed with the pb-query/jsvm types
  (`JsvmApp`, `JsvmDbApp`, `JsvmRecordsApp`, `JsvmRecordSqlApp`, `JsvmDbx`, `JsvmDb`) are app, `$dbx` and `app.db()` receivers. Without it,
  names and type annotations come from the new `settings["pb-eslint"]` keys `appParams`, `appTypes`, `dbxParams`,
  `dbxTypes`, `dbParams`, `dbTypes`, and transaction wrappers from `transactionWrappers: [{ name, callbackArg }]`.
  Nothing is recognised by name by default. All rules use the same receivers.
- pb-query adapters from `pb-query/jsvm` (`createDbx`, `createRecords`, `createRecordSql`) and `pb-query/sdk`
  (`createRecords`) are recognised: their terminals are reads and writes for `no-query-in-loop` (writes with
  `includeWrites`), `layer-boundaries` `dbAccess` (JSVM and SDK adapter terminals), and `no-unbounded-query` reports a
  `createDbx` select ending in `fetch()` without `limit()`.
- `configs.jsvm(files, options?)` and `configs.migrations(files, options?)` set `languageOptions.sourceType` to
  `"script"` by default; `{ sourceType: "module" }` overrides it (L3).
- JSVM globals: `onRecordAuthWithOAuth2Request` (L2), and `require` and `console`, which the JSVM provides but the
  generated `types.d.ts` does not declare (L3). An integration test compares the list with the `types.d.ts` that
  PocketBase 0.40.6 generates.
- `no-unsafe-query-interpolation` checks every argument of `select`, `andSelect`, `orderBy`, `andOrderBy`,
  `groupBy` and `andGroupBy` on dbx chains (L5). In these identifier sinks a `const` holding a validated column name
  (`name` or `table.name`), or a string literal type made only of such names, is accepted.
- `no-node-in-jsvm` reports TypeScript `import x = require("<node builtin>")` (L6).

### Fixed

- `prefer-typed-fields` no longer reports string collection names inside functions passed to the global `migrate()`,
  where `migration-isolation` forbids importing schema objects; strict, jsvm and migrations can be enabled together
  (L4).
- `no-global-app-in-transaction` no longer reports `e.app = txApp` as a direct statement of a
  `e.app.runInTransaction` callback, nor `e.app` uses and `e.next()` after it. Uses before it, conditional or nested
  reassignments, reassignment to another value and `$app` are still reported (E1). Assigning another app afterwards,
  also conditionally, in a loop or in a nested function, ends the exemption, so later `e.app` uses are reported again.
- The `no-unsafe-bulk-write` `dynamicCondition` message recommends a constant `$dbx.exp` text with bound params or a
  pb-query update/delete builder instead of `$dbx.hashExp` (L6).
- `meta.version` equals the package version (it was `0.0.0`); a unit test keeps them equal (L6).
