# Changelog

## Unreleased

### Added

- The new pb-query factories are recognised in every form of loading them: `createAuthRecords`, `createCollections` and
  `createUnsafeRecords` of `pb-query/jsvm`, and `createAuth`, `createBatch`, `createFiles`, `createRealtime` and
  `createCollections` of `pb-query/sdk`, with the new methods of both `createRecords`. Compatibility: code that uses them can
  get new reports.
  - `no-query-in-loop` reports their reads, and their writes with `includeWrites`. `send()` of a batch in a loop is reported
    as `sendInLoop`; queueing items is not. A batch in a `let` binding is followed when the binding only holds batches.
  - `no-unbounded-query` reports `findAll()`, `findByFilter()` without a `limit`, the `findAll...ByCollection()` methods of
    `createAuthRecords` and `fetchAll()` of the SDK's `createCollections`.
  - `layer-boundaries` counts their reads, writes and requests as database access.
  - `no-global-app-in-transaction` covers the new `pb-query/jsvm` adapters, and finders of a `select()` step built outside.
  - `no-unsafe-query-interpolation` checks the rule of `canAccess()` and the filters of the SDK's `createCollections`.
- With type information, parameters typed `JsvmAuthRecordsApp`, `JsvmCollectionsApp` and `JsvmUnsafeRecordsApp` are apps.

### Changed

- `no-global-app-in-transaction` exempts a hoisted function only where every use of its name comes after the transaction
  app is in place, and treats `e["app"]` as `e.app`.
- `no-unbounded-query` reports `findByFilter` with a `limit` of 0 or less or `undefined`, and with `undefined` or `void 0`
  as its options.
- A static member name written as a template literal, such as ``e[`app`]``, counts as that name.

- `no-global-app-in-transaction` accepts `e.app = txApp` inside an `if` branch, loop body, `switch` case or `try` statement for
  the rest of that block, so a hook that assigns it and calls `e.next()` there needs no disable comment. The assignment
  itself is no longer reported. After the block `e.app` is reported again unless every path assigns the transaction app.
  Nested functions are judged as before.

## 0.4.0

### Added

- pb-query factories are recognised through namespace imports, CommonJS `require` (destructuring with renames,
  `const` aliases of the module object, `require("pb-query/jsvm").createContext(...)`) and `const` aliases of the
  factory, and in local bundles whose exports are verified by type information or by the new
  `settings["pb-eslint"].modules` mapping. Shadowed `require`, same-named modules and functions, unmapped dynamic paths
  and `let`/`var` aliases are not followed. All four pb-query rules share this result.
- `createSchemaSql` of `pb-query/jsvm` is a pb-query adapter: its `fetch()` is a read and its `execute()` a write.
- `layer-boundaries` takes an optional `transactionControl` list of layers that may start `runInTransaction`. With it,
  starting a transaction is no longer database access (it is reported as `transactionControl` outside those layers),
  while query runs and native app calls stay checked against `dbAccess` inside and outside the callback. Without it
  nothing changes.
- `no-global-app-in-transaction` judges by the app a run executes on: contexts, adapters and queries keep the app they
  were created from through aliases, destructuring, same-file helper arguments and returns, and `let`/`var` bindings whose
  every value agrees. New reports: an outer app alias used inside the callback (also to create a new context there), a
  detached write `execute`, and outer contexts held in `let` bindings or returned by helpers. A query whose app cannot be
  established is not reported, and a context made from a transaction app outside the callback no longer is.

### Changed

- `no-unbounded-query` judges the bound of the final result. Compatibility: code that passed before can get new reports,
  including under `configs.strict`:
  - `pbQuerySelectWithoutLimit` for a compound whose `limit()` sits only on a member (`a.limit(5).unionAll(b).fetch()`);
  - the new `recordsWithoutLimit` for `fetchAll()`, `fetchPage(page, 0 | negative)` of the `pb-query/jsvm` and
    `pb-query/sdk` record adapters and `createRecordSql` `fetch()` without `limit()`;
  - the new `invalidLimit` for a negative literal `limit()` on pb-query selects and `createRecordSql`;
  - `selectWithoutLimit` for a native dbx `limit()` set only in a branch, loop body or callback.

  An intended full read is marked with `// eslint-disable-next-line pb/no-unbounded-query -- <reason>`.

- Compatibility: `no-global-app-in-transaction` can now report outer app aliases, detached write `execute` calls and
  outer contexts held in `let` bindings or returned by helpers. Code that passed under 0.3.0 can therefore get new
  reports. It no longer reports a context made from a transaction app outside the callback.

### Fixed

- `no-unbounded-query` no longer reports `fetch()` of a `returning(...)` write (INSERT ... SELECT included).

## 0.3.0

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
