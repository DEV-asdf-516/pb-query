# SQLite coverage (CAP-01)

This private workspace holds the CAP-01 coverage data: the reviewed official basis (`sources/`), the independent ID list
(`manifest/`), one probe record per executed PocketBase binary (`runtimes/`), the status of every ID per runtime
(`status.json`), the goal-named required IDs (`required-ids.json`) and the generated `REPORT.md`
(`npm run report -w tests/sqlite-coverage`). `npm run test:unit -w tests/sqlite-coverage` checks that every status is backed
by its evidence.

## IDs outside the required list

The IDs below left `required-ids.json` (UD-018, UD-019). They stay in the manifest, the baseline and every runtime
denominator, keep their own status in `status.json` and are listed with that status in `REPORT.md`. Only the required-ID
gate no longer demands a passing status for them.

### Spellings of a meaning another ID carries (UD-018)

Each of these alternatives only respells a meaning that the ID in the second column carries; pb-query emits that ID's form.

| ID | Meaning carried by |
|---|---|
| `syntax.expr.not-equal` | `syntax.expr.not-equal-ansi` |
| `syntax.expr.equal-double` | `syntax.expr.equal` |
| `syntax.expr.isnull` | `syntax.expr.is` |
| `syntax.expr.notnull` | `syntax.expr.is-not` |
| `syntax.expr.not-null` | `syntax.expr.is-not` |
| `syntax.expr.in-empty` | `syntax.expr.in-list` |
| `fn.match/2` | `syntax.expr.match` |
| `syntax.select-core.all` | `syntax.select-core.from-table` |
| `syntax.select-stmt.limit-comma` | `syntax.select-stmt.limit-offset` |
| `syntax.compound-select-stmt.limit-comma` | `syntax.compound-select-stmt.limit-offset` |
| `syntax.join-operator.join` | `syntax.join-operator.inner` |
| `syntax.join-operator.left-outer` | `syntax.join-operator.left` |
| `syntax.join-operator.right-outer` | `syntax.join-operator.right` |
| `syntax.join-operator.full-outer` | `syntax.join-operator.full` |
| `syntax.join-operator.natural-inner` | `syntax.join-operator.natural` |
| `syntax.numeric-literal.hex` | `syntax.numeric-literal.integer` |
| `syntax.numeric-literal.digit-separator` | `syntax.numeric-literal.integer` |
| `syntax.numeric-literal.exponent` | `syntax.numeric-literal.decimal` |
| `syntax.signed-number.plus` | `syntax.literal-value.numeric` |
| `syntax.literal-value.true` | `syntax.literal-value.numeric` |
| `syntax.literal-value.false` | `syntax.literal-value.numeric` |
| `syntax.insert-stmt.no-column-list` | `syntax.insert-stmt.insert-values` |
| `syntax.create-table-stmt.temporary` | `syntax.create-table-stmt.temp` |
| `syntax.create-view-stmt.temporary` | `syntax.create-view-stmt.temp` |
| `syntax.create-trigger-stmt.temporary` | `syntax.create-trigger-stmt.temp` |
| `syntax.begin-stmt.transaction-keyword` | `syntax.begin-stmt.begin` |
| `syntax.commit-stmt.transaction-keyword` | `syntax.commit-stmt.commit` |
| `syntax.rollback-stmt.transaction-keyword` | `syntax.rollback-stmt.rollback` |
| `syntax.rollback-stmt.to-savepoint-keyword` | `syntax.rollback-stmt.to-savepoint` |
| `syntax.release-stmt.savepoint-keyword` | `syntax.release-stmt.release` |
| `syntax.attach-stmt.database-keyword` | `syntax.attach-stmt.attach` |
| `syntax.detach-stmt.database-keyword` | `syntax.detach-stmt.detach` |
| `syntax.expr.bind-parameter-numbered` | `syntax.expr.bind-parameter-question` |
| `syntax.expr.bind-parameter-colon` | `syntax.expr.bind-parameter-question` |
| `syntax.expr.bind-parameter-at` | `syntax.expr.bind-parameter-question` |
| `syntax.expr.bind-parameter-dollar` | `syntax.expr.bind-parameter-question` |

The bind parameter forms pair with `syntax.expr.bind-parameter-question`: pb-query binds every value as a dbx `{:name}`
placeholder, which dbx turns into the `?` that `app.db().newQuery()` passes to SQLite.

### NOT MATCH (UD-019)

| ID | Status | Probe error | Alternative path |
|---|---|---|---|
| `syntax.expr.not-match` | unresolved | `unable to use function MATCH in the requested context`: FTS5 accepts MATCH only as a positive constraint | `rowid NOT IN (SELECT rowid FROM <fts5 table> WHERE <fts5 table> MATCH ?)` |

### Table-valued pragmas without a DSL source

`pragma.ignore_check_constraints.table` and `pragma.writable_schema.table` are the table-valued forms of two runtime
`pragma_*` modules. Their probes succeed on both darwin records, but `pragmaTable` has no member for them, so both stay
`missing` in the denominator and outside the required list.

### Settable pragmas that can corrupt the database (UD-025)

`pragmaSet()` excludes these two pragmas on purpose: setting them lets a statement rewrite the schema cookie or the schema
table directly, which can corrupt the database, and dangerous execution paths may not raise coverage (REQ-028).

| ID | Status | Reason |
|---|---|---|
| `pragma.schema_version.set` | unresolved | a wrong schema_version makes connections use a stale schema and can corrupt the database |
| `pragma.writable_schema.set` | unresolved | writable_schema lets ordinary statements edit sqlite_schema, which can corrupt the database |

## Verification disclosure

This section records what had actually been executed when it was written and what had not.

### Coverage gate

- `tests/committed.test.ts` runs `checkCoverage` with the required-ID gate on. All 932 required IDs are `supported`,
  `restricted` or `runtime-unavailable` on darwin_arm64. `tests/check.test.ts` checks the gate itself on a mutated copy.
- The `tests` field of each `status.json` entry lists the compile, type and runtime test files whose titles carry that
  ID's `[cov:<ID>]` tag. `tests/committed.test.ts` fails if the field drifts from the tag scan. Entries without tags have
  no `tests` field.
- No status was raised to pass the gate, and no manifest, baseline or probe entry was removed.

### Status counts per runtime

| Runtime | supported | compile-only | missing | runtime-unavailable | restricted | unresolved | Full support |
|---|---|---|---|---|---|---|---|
| darwin_arm64 | 884 | 0 | 22 | 33 | 68 | 63 | no |
| darwin_amd64 | 0 | 884 | 22 | 33 | 68 | 63 | no |
| linux_amd64 | 0 | 0 | 0 | 0 | 0 | 1070 | no |
| linux_arm64 | 0 | 0 | 0 | 0 | 0 | 1070 | no |

`REPORT.md` is the authoritative source for these counts and lists every missing, unresolved and restricted ID with its reason. 100%
support is not claimed on any runtime.

### What was not executed

- **Linux runtimes.** No probe ran on linux_amd64 or linux_arm64 (UD-003: Docker was not available), so every ID is
  shown there as unresolved, with no execution evidence and no support claim.
- **darwin_amd64.** Its evidence is the probe record of the official darwin_amd64 binary. The DSL compile, type and
  PocketBase integration tests used for this coverage ledger ran against the darwin_arm64 binary, not darwin_amd64.
  Compile/type evidence is shared; it does not raise the amd64 execution numerator.
- **Performance.** See the completed feature_006 AC-019 measurements and their limits in `tests/perf/RESULTS.md`.
- **Consumer porting.** The consumer-porting comparison uses only synthetic fixtures (marked `synthetic` in
  `tests/perf/src/fixtures.ts`). Real porting cost and its reproduction in the consumer projects are unverified.
- **Final runs.** The final `npm test` and `npm run lint` run is the completion check of the feature runner, and
  this document does not record its result.

### Limits

- **Restricted IDs.** These run only on a stated supported path. Examples: savepoints, ATTACH/DETACH and pragma sets
  only on a transaction app; BEGIN/COMMIT/END/ROLLBACK never run, because PocketBase owns transactions; SQLite
  3.54-only date-time forms return NULL on 3.53.4.
- **Runtime-unavailable IDs.** These fail on the official binary with an engine-level cause shown in its runtime record.
  Examples: REGEXP, `median`, the percentile functions, and UPDATE/DELETE ORDER BY/LIMIT.
- **IDs outside the required list.** The IDs listed above keep their missing or unresolved status in the denominator.

### Compatibility changes

These are listed in the Unreleased sections of `packages/pb-query/CHANGELOG.md` and `packages/pb-eslint/CHANGELOG.md`:

- `createRecordSql` `limit()` now throws for a negative count.
- `createRecordSql` accepts a call without `$dbx` and reads the global when a query runs.
- `no-unbounded-query` adds reports for the bound of the final result and for record adapters without a limit.
