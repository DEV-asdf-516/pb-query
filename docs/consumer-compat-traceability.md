# Consumer compatibility traceability

Except for the [REQ-01 to REQ-08 rows](#data-api-goal-req-01-to-req-08), this is the record of feature_002. Every item found when applying pb-query and pb-eslint 0.1.0 to the two consumer projects, with its resolution, the
tests or measurements that prove it, and its status. All tests use independent virtual schemas; integration specs
run against a real PocketBase 0.40.6. Status values: **done**, **not adopted** (with the reason), **open** (with the
remaining limit).

Paths: `pbq/` is `packages/pb-query/`, `pbe/` is `packages/pb-eslint/`, `it/` is `tests/integration/specs/`,
`perf/` is `tests/perf/`.

## pb-query: SQL and writes (R1-R5)

| Item | Resolution | Evidence | Status |
| --- | --- | --- | --- |
| R1 unique sort-key swap | `update().set()` takes typed expressions per column (`neg(T.sort)`, values, `fn.coalesce(scalar(...), T.col)` from `jsonRows`), so the negative-temporary swap and the per-key reorder run as pb-query statements | `pbq/tests/sql-expressions.test.ts`, `pbq/tests/sql-expressions-types.test.ts`, `it/sql-expressions.spec.ts` (swap under a unique index, results and plans against hand-written SQL), `it/sql-bulk-writes.spec.ts` | done |
| R2 per-key bulk update and CASE | `jsonRows` per-key values through `fn.coalesce(scalar(...), col)` and `caseWhen(...).when(...).else(...)` state transitions in one UPDATE; `json_each` chosen (one binding; same rows and plan as hand-written SQL) | `pbq/tests/sql-bulk-writes.test.ts`, `pbq/tests/sql-expressions.test.ts`, `it/sql-bulk-writes.spec.ts`, `it/sql-expressions.spec.ts`; perf fixture `json-rows-update` | done |
| R3 INSERT ... SELECT and binding limit | `insertInto(T).select(query)` (column list from output keys, checked by type and at runtime) and `jsonRows` as the only table-function source (FROM only, columns declared by kind or by table field, no SQL string arguments). Measured: 32766 bindings run, 32767 fail with `too many SQL variables` and write nothing; pb-query never splits, README documents rows x columns and `jsonRows` | `pbq/tests/sql-bulk-writes.test.ts`, `pbq/tests/sql-bulk-writes-types.test.ts`, `it/sql-bulk-writes.spec.ts`; perf fixture `json-rows-insert` | done |
| R4 comparison with a scalar subquery | Comparisons take expressions, fields and `scalar(subquery)` with type and scope checks | `pbq/tests/sql-expressions.test.ts`, `pbq/tests/sql-expressions-types.test.ts`, `it/sql-expressions.spec.ts` | done |
| R5 partial index and bound values | Measured with bound `EXPLAIN QUERY PLAN`: literal `flag = 1` and bound `flag = {:p0}` (1 or true) all use the partial index, without statistics and after ANALYZE. No literal API; README records the measurement | `it/sql-query-shapes.spec.ts` (plan of a pb-query bound query on a partial index) | done (no API by decision) |

## pb-query: Record access and adapters (R6-R9)

| Item | Resolution | Evidence | Status |
| --- | --- | --- | --- |
| R6 save a loaded Record | `createRecords(app).update(C, record, data)`: collection check before `set`/`save` (`PbQueryError`), then `app.save` with validation and hooks on the caller's app; no re-read | `pbq/tests/jsvm-adapter.test.ts`, `it/jsvm-record-access.spec.ts` (only the UPDATE is logged, `e.record` saved in a hook, wrong collection rejected before any statement, rollback in `txApp`); perf fixture `record-save` | done |
| R7 minimal app types | `JsvmDbApp` (`db()`), `JsvmRecordsApp`, `JsvmRecordSqlApp` per adapter; `JsvmApp` satisfies all three and adds `findCollectionByNameOrId` and `runInTransaction` | `pbq/tests/jsvm-app-types.test.ts`, `it/writes.spec.ts` | done |
| R8 cached collection lookup in create | `create` uses `findCachedCollectionByNameOrId`; measured on 0.40.6 it logs only the INSERT (the uncached lookup adds a `_collections` SELECT). Cache-mismatch case documented as unsupported | `it/jsvm-record-access.spec.ts`; `perf/specs/equivalence.spec.ts` (0.1.0 `record-create` runs one extra statement) | done |
| R9 field name accessor | `nameOf(table or field)` returns the stored name as an exact literal; path/via fields are type errors | `pbq/tests/public-helpers.test.ts`, `it/public-helpers.spec.ts` | done |

## pb-query: data access gaps (D1-D11)

| Item | Resolution | Evidence | Status |
| --- | --- | --- | --- |
| D1 nullable scans returned native values | `scan` unwraps nullable slots once (`null` stays `null`, otherwise `valueOf()`); NULL, `""`, 0 and false stay distinct. Output keys `DynamicModel` renames or rejects (`sF`, `bT`, `oAuth2`, `_x`, case-only pairs) are scanned under positional names and mapped back | `it/output-aliases.spec.ts` (native loss and HTTP 500 reproduced, 27 keys and composite queries through `createDbx`), `it/sql-nullable.spec.ts` (fails on 0.1.0, passes now: json, LEFT JOIN, aggregate, raw and compound values), `pbq/tests/dbx-adapter.test.ts`; `perf/specs/equivalence.spec.ts` (0.1.0 nullable fixtures differ, working tree equal to vanilla) | done |
| D2 derived table (LIMIT inside COUNT) | `select(...).as(name)` derived tables in FROM/JOIN, fields from the select items, outer references kept in scope | `pbq/tests/sql-query-shapes.test.ts`, `pbq/tests/sql-query-shapes-types.test.ts`, `it/sql-query-shapes.spec.ts`; perf fixture `derived-count` | done |
| D3 CROSS JOIN | `crossJoin(T).on(...)` renders `CROSS JOIN ... ON` | same files; perf fixture `cross-join` | done |
| D4 keyset outer bound | `keyset()` with 2+ sorts adds the first sort's bound; measured: bounded form plans SEARCH on the first column, the OR alone SCAN or MULTI-INDEX OR | `pbq/tests/sql-query-shapes.test.ts`, `it/sql-query-shapes.spec.ts`; perf fixture `keyset-bounded` | done |
| D5 native Records from pb-query conditions | `createRecordSql(app, dbx)` (one `recordQuery` + `andWhere($dbx.exp)`, sorting and paging, native Records, no projection because a projected Record saves zero values) and `dbxExp(dbx, C, condition, prefix)` with `<prefix>_pN` parameters (measured: reused names in one query bind the last value) | `pbq/tests/record-sql.test.ts`, `pbq/tests/record-sql-types.test.ts`, `it/jsvm-record-access.spec.ts` (byte-identical response to hand-written `recordQuery`, two prefixes in one query); perf fixtures `record-sql-read`, `dbx-exp` | done (projection not adopted: data-loss risk, UD-002) |
| D6 SDK getOne and skipTotal | `getOne(id)` with fields and expand only (rejects where/orderBy); `fetchPage(page, perPage, { skipTotal })` passes it only when given | `pbq/tests/sdk-adapter.test.ts`, `pbq/tests/sdk-adapter-types.test.ts`, `it/sdk-adapter-compat.spec.ts` | done |
| D7 request-only body fields | `create`/`update` `options.extra`, typed so collection fields and `id` are rejected, and checked at runtime; an own `__proto__` key of `data` or `extra` stays data and never becomes the body's prototype | same files | done |
| D8 date values | `dateToMs(text)` pure helper (null and "" give null, other text throws); default scans stay text, no scan option | `pbq/tests/public-helpers.test.ts`, `it/public-helpers.spec.ts` | done (scan option not adopted: one helper covers every read path without a second result type) |
| D9 JSVM global stubs in unit tests | `createDbx`/`createRecords`/`createRecordSql` accept injected helpers, resolved when a query runs | `pbq/tests/jsvm-adapter.test.ts`, `pbq/tests/dbx-adapter.test.ts` (fake app, no global stubs) | done |
| D10 raw-fragment execution path | Measured both paths; every select runs through `newQuery(...).bind(...).all()` (perf4-path adopted, d10-builder not adopted); README lists the path of each query shape | `perf/RESULTS.md` (perf4-path, d10-builder), `perf/specs/scan-paths.spec.ts`, `pbq/tests/scan-path.test.ts` | done |
| D11 back-relation expand | One-argument `via(relation)` is an expand handle named `<table>_via_<field>`; cardinality from a unique index (codegen `unique`) | `pbq/tests/back-relation.test.ts`, `pbq/tests/codegen.test.ts`, `it/back-relation-expand.spec.ts` (SDK and JSVM) | done |

## pb-eslint (L1-L6, E1)

| Item | Resolution | Evidence | Status |
| --- | --- | --- | --- |
| L1 parameter receivers | Typed receivers (pb-query/jsvm types, `JsvmRecordSqlApp` included) and settings (`appParams`/`appTypes`/`dbxParams`/`dbxTypes`/`dbParams`/`dbTypes`/`transactionWrappers`) feed the shared receiver analysis; pb-query adapters recognised from their imports; applied to every rule, `layer-boundaries` `dbAccess` included | `pbe/tests/receivers.test.ts` (positive, negative, shadowing, unrelated same-named objects, wrappers, typed and untyped, and the public types of the workspace `pb-query` sources) | done |
| L2 missing OAuth2 hook global | `onRecordAuthWithOAuth2Request` added | `it/jsvm-globals.spec.ts` (list equals the generated `types.d.ts` declarations of PocketBase 0.40.6 plus `require`, `console`), `pbe/tests/plugin.test.ts` | done |
| L3 require, console and sourceType | `require` and `console` added as runtime globals (documented as outside `types.d.ts`); `configs.jsvm`/`configs.migrations` default to `sourceType: "script"` with a `{ sourceType: "module" }` option | same files | done |
| L4 prefer-typed-fields vs migration-isolation | `prefer-typed-fields` skips functions passed to the global `migrate()`; `migration-isolation` unchanged | `pbe/tests/prefer-typed-fields.test.ts`, `pbe/tests/presets.test.ts` (strict + jsvm + migrations: only migration-isolation reports in a migration, runtime code still reports) | done |
| L5 identifier sinks | `select`/`andSelect`/`orderBy`/`andOrderBy`/`groupBy`/`andGroupBy` arguments are SQL sinks; validated-identifier constants and literal types accepted only there | `pbe/tests/no-unsafe-query-interpolation.test.ts` | done (every identifier-sink argument is judged, bare parameters and call results included) |
| L6 message, version, import-equals | `dynamicCondition` recommends bound `$dbx.exp` params or pb-query builders; `meta.version` equals package.json (unit test); TS `import x = require("fs")` reported | `pbe/tests/no-unsafe-bulk-write.test.ts`, `pbe/tests/plugin.test.ts`, `pbe/tests/no-node-in-jsvm.test.ts` | done |
| E1 e.app = txApp reassignment | Exact top-level `e.app = <callback param>` exempts later `e.app` uses and `e.next()`; earlier use, conditional/nested reassignment, other values and `$app` still reported; assigning another app afterwards (conditional, loop, nested function, compound or destructuring included) ends the exemption | `pbe/tests/no-global-app-in-transaction.test.ts` | done |

## Codegen (G1-G2)

| Item | Resolution | Evidence | Status |
| --- | --- | --- | --- |
| G1 reproducible export | `pb-query normalize` / `normalizeSchema`: sorted by name, collection-level `created`/`updated` dropped, everything else kept; README documents the export procedure; the integration export helper uses it | `pbq/tests/codegen.test.ts` (two exports with different timestamps and order give byte-identical files and modules, `check` passes and writes nothing, invalid input exits 1 without writing), `it/codegen-export.spec.ts`, `tests/package/check.mjs` | done |
| G2 generated file in consumer checks | README: ignore the generated path only in Prettier, regular and fast-check ESLint configs and comment checks; no output-format option | `pbq/README.md` (The generated file in your checks) | done (no format option: path ignores are enough and keep rules active elsewhere) |

## Data API goal (REQ-01 to REQ-08)

The call sites of dazbeat (REQ-01 to REQ-05) and bwr_portal (REQ-06 to REQ-08) that the data API work has to solve. "Package" says what
the tests of this repository prove with virtual schemas and PocketBase 0.40.6. "Consumer" is the port in an isolated copy of the real
project with its own schema, tsconfig and installed TypeScript. The ports were run on 2026-12-20 with the reviewed packages, outside this repository, so
nothing here reproduces them. In both copies the hook build, type check and all unit and integration tests pass, in dazbeat also the site build and
lint; in bwr_portal lint reports only the measuring scripts added for the comparison. The ported code adds no cast and no disable comment. The original projects were not changed.

| Item | Resolution | Package evidence | Package | Consumer |
| --- | --- | --- | --- | --- |
| REQ-01 live collection rules | `createCollections(app).rules(COLLECTION)` | `pbq/tests/live-collections.test.ts`, `pbq/tests/live-collections-types.test.ts`, `it/collection-metadata.spec.ts`, `tests/package/consumer/live-collections.ts` | done | done |
| REQ-02 collection ID | Codegen keeps the ID; `collectionIdOf(COLLECTION)` | `pbq/tests/collection-id.test.ts`, `pbq/tests/collection-id-types.test.ts`, `it/collection-metadata.spec.ts`, `tests/package/consumer/collection-id.ts` | done | done |
| REQ-03 delete a loaded Record | `records.delete(COLLECTION, record)`, no `findRecordById` | `pbq/tests/native-record.test.ts`, `it/native-record.spec.ts`, `tests/package/consumer/native-record.ts` | done | done |
| REQ-04 SDK OAuth2 and refresh | `createAuth(pb).authWithOAuth2(USERS, ...)`, `.authRefresh(USERS)` | `pbq/tests/sdk-auth.test.ts`, `pbq/tests/sdk-auth-types.test.ts`, `it/sdk-auth.spec.ts` (local provider), `checkSdkAuth` in `tests/package/check.mjs` (SDK 0.29.0 and 0.28.1) | done; Google sign-in and refresh ran once by hand in Chrome on 2026-12-21, equal to the SDK alone | done in its unit tests with mocked SDK methods; the port itself did not run against a real external provider |
| REQ-05 `e.app = txApp` in a hook | `no-global-app-in-transaction` accepts it for the rest of the block | `pbe/tests/no-global-app-in-transaction.test.ts` | done | done; the disable comment is gone |
| REQ-06 scalar without outer references | Outer references infer `never` with `exactOptionalPropertyTypes` off too | `pbq/tests/scalar-inference-types.test.ts`, `it/scalar-neighbor.spec.ts`, `tests/package/consumer/scalar.ts` | done | done |
| REQ-07 read, judge and save one Record | `NativeRecord<C>`, `records.update(COLLECTION, record, data)`; `dbxExp` keeps the dbx's expression type | `pbq/tests/native-record.test.ts`, `pbq/tests/native-record-types.test.ts`, `it/native-record.spec.ts`, `tests/package/consumer/native-record.ts` | done | done |
| REQ-08 clear an optional field | Optional selects take `""`; hook data skips `undefined` | `pbq/tests/optional-values.test.ts`, `pbq/tests/optional-values-types.test.ts`, `it/optional-values.spec.ts`, `tests/package/consumer/optional-values.ts` | done | done |

Reproduce the package column with `npm test`.

## Performance (PERF1-PERF6)

Measured on PocketBase 0.40.6 with `npm run perf` (baseline-0.1.0, post-d1, candidate runs and the final run under
`perf/results/`). Each candidate was judged by the DES-003 rule against post-D1 (5 paired trials, gain beyond the
run-to-run spread); see `perf/RESULTS.md` for numbers.

| Item | Resolution | Evidence | Status |
| --- | --- | --- | --- |
| PERF1 builder allocation | perf1-wrap (shared builder methods, frozen instances holding only node/query) and perf1-fetch (fetchFirst/fetchOne cap the compiled limit) adopted; branch independence kept | `perf/results/candidates/perf1-wrap.json`, `perf1-fetch.json`, `pbq/tests/builder-reuse.test.ts` | done |
| PERF2 AST and compile | perf2-patch (patchNode without object spread) adopted; perf2-compile (renderer class, loop rendering) not adopted: no gain over its `before`. No SQL-shape cache: a cache may not outlive a request or transaction, and within that scope a shape is not built twice (see perf3-model) | `perf/results/candidates/perf2-patch.json`, `perf2-compile.json`, `perf/results/bulk-confirm.json`, `views-attribution*.json`, `views-loop.json`, `fixed-cost.json`, `compact-values.json`, `perf/RESULTS.md` (final-v2, compact-values) | open: `views-100` misses the 0.20 ms p50 budget (0.25 / 0.28 ms, small / large); most of it is the fixed cost of two queries, and `inJson()` makes the reads about 13 % faster without closing it. Its individual p95 is over 0.50 ms because of garbage collection. The bulk inserts meet every budget since `values()` keeps a flat cell list instead of a node per cell (`bulk-insert-json` 0.16 / 0.17 ms, `bulk-insert-bind` 0.09 / 0.08 ms) |
| PERF3 scan and mapping | perf3-scan (one-pass scan) not adopted: no gain over its `before` (the per-cell native read vanilla also pays dominates). perf3-model (DynamicModel/arrayOf reuse) not adopted: at most 0.0013 ms per query, below the spread, and a reused `arrayOf` result appends to its earlier rows in the JSVM | `perf/results/candidates/perf3-scan.json`, `perf/specs/scan-paths.spec.ts` | not adopted (measured) |
| PERF4 native call path | perf4-path adopted: every select runs `newQuery(...).bind(...).all()`; the native builder with `$dbx.exp` (d10-builder) not adopted | `perf/results/candidates/perf4-path.json`, `d10-builder.json`, `perf/results/perf4-recheck.json` | done: measured again with protocol 2, most reads 2-8 % faster, `claim` and `partial-index` no gain |
| PERF5 schema and module init | perf5-bind (field methods built once per category) adopted: one 20-field declaration 2.0 ms to 0.2 ms; perf5-declare not adopted (validation and freezing are kept contracts, under 5 % of the remaining cost); perf5-lazy not attempted (excluded once perf5-bind was adopted) | `perf/results/candidates/perf5-bind.json`, `pbq/tests/field-identity.test.ts` | done |
| PERF6 adapter and Record re-reads | Native re-reads removed by R6 (`update(C, record, data)`) and R8 (cached collection lookup), measured by the `record-save` and `record-create` fixtures; adapter creation was not changed: `createDbx` 0.004 ms and `createRecords` 0.003 ms in the final run, under 6 % of the PK lookup; `record-create` 0.051 ms against 0.094 ms in 0.1.0 (one statement fewer), `record-save` 0.047 ms | `perf/results/final.json`, `perf/RESULTS.md` (final section), `it/jsvm-record-access.spec.ts` | done (adapter creation unchanged by measurement) |

Final budget and regression results per query shape are in the `final-v2` section of `perf/RESULTS.md`, generated from
`perf/results/final-v2.json` by `npm run report -w tests/perf -- final-v2`: 40 of 43 shapes meet the batch-mean budget at each scale,
and the three misses are listed under PERF2. Individual executions also exceed the p95 budget for `views-2` (small) and
`in-100` (large). `perf/results/compact-values.json` measures the later change after which the two bulk inserts meet the budget. The earlier `final` run (timing protocol 1) is kept as history.
