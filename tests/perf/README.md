# pb-query perf harness

Measures pb-query inside a real PocketBase 0.40.6 JSVM against hand-written vanilla dbx on the same data, SQL meaning,
parameters, statement count, scan types and return shape. The fixtures use an independent virtual schema
(`pf_owners`, `pf_items`, `pf_events`, `pf_tokens`, and for the `sx-*` fixtures `pf_handles`, `pf_entries`, `pf_parts` and the
FTS5 table `pf_entries_fts` from `pb_migrations/1800000100_perf_sqlite_syntax.js`); no consumer collection or rule is reproduced.

## Commands

| Command | What it does |
|---|---|
| `npm run test:integration -w tests/perf` | Deterministic check (part of `npm test`): every fixture once per variant on a `--dev` server; asserts equal rows, equal statement counts from the `--dev` SQL log and equal `EXPLAIN QUERY PLAN` between pb-query and vanilla, lists what 0.1.0 cannot express, and validates every file in `results/`. Never asserts a duration. |
| `npm run perf -- --name <run>` | Timing run. Writes `results/<run>.json` when the run satisfies the results contract, otherwise `.build/<run>.json` with the list of problems. |
| `npm run report -w tests/perf -- final-v2` | Renders the tables of a protocol 2 run, which holds its own `post-d1` variant, between the paired-report markers of `RESULTS.md`; checked by the spec like the row below. |
| `npm run report -w tests/perf -- <final run> <post-d1 run>` | Renders the budget, post-D1 regression and cold tables from `results/<final run>.json` and `results/<post-d1 run>.json` and writes them between the report markers of `RESULTS.md`. The spec re-renders them and fails when `RESULTS.md` differs, so the tables are never edited by hand. |
| `npm run report -w tests/perf -- select-final` | Renders the final tables of the select work (budget verdict, regression check, every fixture, stages, allocation) from `results/select-final.json`, `diagnostics/select-final.json` and `results/select-baseline.json` between the select-report markers of `RESULTS.md`; checked by the spec in the same way. |
| `npm run gc -w tests/perf -- --name <run>` | GC diagnostic: collections and allocated bytes per operation from the Go GC log. Writes `diagnostics/<run>.json`; it times nothing. |
| `npm run candidate -w tests/perf -- select-<candidate> --targets <fixtures> [--metric p50\|p95\|bytes]` | Applies the adoption rule of the select work (below) to `results/select-<candidate>.json`. |

`npm run perf` options (defaults in brackets):

- `--variants` [`0.1.0,worktree,vanilla-native,vanilla-plain`]: preset names or `name=git:<commit>`, `name=dir:<repo-relative path>`, `name=worktree`.
  `0.1.0` is `git:ee95d33`, extracted with `git archive` into `.variants/<commit>/`. `dir:` variants are pb-query source snapshots
  (a copy of `packages/pb-query` with `src/`, plus an optional `SNAPSHOT.json` `{ "commit": "..." }`) kept under the gitignored `.snapshots/`.
- `--fixtures` [all], `--scales` [`small,large`], `--trials` [5], `--samples` [200 per trial], `--sample-ms` [10], `--warmup-ms` [200], `--singles` [200 individually timed operations per trial],
  `--http-requests` [50 per cell and trial], `--cold-fixtures` [`pk,views-100`].
- `--candidate` marks a PERF candidate run (DEC-006): the variants must include `post-d1`, `before` and `worktree`, vanilla is not
  needed, and the file goes to `results/candidates/<run>.json`. `npm run candidate -w tests/perf -- <run> --targets <fixtures>`
  applies the adoption rule against the small-scale spread in `results/post-d1.json`. It names any non-targeted fixture to rerun
  as `<run>.rerun` before a slowdown counts (UD-006).
- `--max-load <n>` waits before every timing trial until the one-minute load average is below `n`. The limit and the load average at
  the start and end of every trial are stored in `load`, repeated trials included.
- `--resume` continues an interrupted run with the same options from `.build/<run>.partial.json`. It refuses when the package source of a
  variant, the harness, PocketBase, Node, the OS, the CPU or the Go settings changed, or when the partial file recorded no hashes; `--max-minutes <n>` stops
  cleanly before the next unit (a `--dev` check pass per scale, a cold trial, or one timing trial per scale) once `n` minutes have passed.
  A full default run takes about 75 minutes.

## Protocol

- Every variant is bundled with esbuild (`format: cjs`, `target: es2015`, `platform: neutral`, `bundle: true`) from its pb-query
  `src/` into its own CommonJS hook module; the vanilla variants and the in-VM runtime use the same settings.
- `vanilla-native` stops after the native scan; `vanilla-plain` adds the same plain-object conversion pb-query returns
  (nullable cells become JS `null`/primitives).
- Statement counts and plans come only from the deterministic pass on a `--dev` server: the statements PocketBase logs between
  two marker queries, each explained with `EXPLAIN QUERY PLAN` (the logged SQL has parameters inlined). Timing passes run without `--dev`.
- Timing runs inside the JSVM with a microsecond clock (`new DateTime().time().unixMicro()`; one reading costs 1-2 us, recorded as
  `environment.clockReadUs`). A warm sample is one batch of operations sized to about `--sample-ms`; ms/op = elapsed / batch.
- A write fixture is timed operation by operation and the batch is the sum: `prepare` runs once per batch outside the timing, and
  after every operation `reset` restores only the rows it wrote (`hooks/shared.ts` `resets`), between two clock intervals. So every
  operation starts from the seeded state and no reset cost, nor a correction for it, is in the figure. Reset time is recorded
  separately (`resetMs` per sample, `resetMeanMs` per operation). Each write figure contains about one clock reading.
- `p50Ms`/`p95Ms` are percentiles of **batch means**: a pause that hits one operation is averaged over its batch. `single` holds the
  percentiles of individually timed executions; use that p95 for "how slow can one query be". `meanMs` is total time over operations.
- This is timing protocol 2 (`protocol.version`). Files without a version used 1 ms `Date.now()` batches and subtracted the cost of
  resets run on already restored state, so their bulk cells still hold the difference between deleting 20 rows and deleting none.
  Cells of the two protocols must not be compared or merged; `--into` refuses it.
- Every file records `sourceSha256` per pb-query variant (its `src/` directory), `harnessSha256` (the drivers in `src/` with the scales, the fixtures, the
  hooks, routes and migrations, the PocketBase pin and the code that starts the server) and `goRuntime` (`GOGC`, `GOMEMLIMIT`, `GOMAXPROCS`).
  Timing runs drop an inherited `GODEBUG`.
- `--into` compares them, the environment and the timing settings with the file and refuses a difference before it measures anything.
  `--re-measure "<reason>"` accepts an intended one: the `reMeasured` entry then holds the reason and the list of `differences`. Files written
  before the hashes existed always need a reason. Every variant the file holds for a fixture must be re-measured in the same run, whatever the
  reason, because their trials are paired. `records-final` also pairs a write with its `-native` and `-none` fixtures: re-measure the three together, the
  report refuses trials of different runs.
- A trial whose median `vanilla-plain` cell runs more than 1.25 times slower than that cell's fastest trial was slowed by the machine
  and is repeated, at most twice. The test reads vanilla cells only, so a slow pb-query result never triggers it, and every
  repeated trial is listed in `discardedTrials`.
- For each scale and trial one fresh
  server runs every fixture with the variants back to back, rotated by trial (paired trials). A cell's p50/p95 is the median of its
  trial p50/p95; the spread is the min/max of the trial p50s.
- The HTTP pass runs one operation per request without in-VM timing and is timed by the client.
- Cold samples are the first request after a fresh small-scale server start, per variant (HTTP time, require time, first operation),
  plus whether a second request re-evaluated the bundle.
- Stage cells (pb-query only) stop after one stage: `schema-declare` (one 20-field collection, the PERF5 target), `adapter-dbx`,
  `adapter-records`, and `<fixture>~chain`, `~compile`, `~prebuilt` for `pk`, `rows-100-wide`, `views-100` and `insert`.
  `stages` in the results derives chain, compile, prebuilt fetch, native execute (`vanilla-native`), conversion
  (`vanilla-plain` minus `vanilla-native`) and overhead over `vanilla-plain`. Stage cells add no query (checked by the spec).
- Select stages: `views-2`, `views-20`, `views-100` and `views-100-json` have the cells `~chain`, `~compile`, `~slots` (the variant's own
  projection slot analysis, the helper lookup and the scan shapes), `~exec` (both statements from SQL compiled in `prepare` into native
  rows, no conversion) and `~prebuilt`; `~ids` builds the input. `selectStages` derives per fixture builder (`chain` - `ids`), compile
  (`compile` - `chain`), scan preparation (`slots`), execution (`exec`) and conversion (`prebuilt` - compile - `slots` - `exec`). Every
  figure is `measured` (one cell) or `derived` (from the cells in `from`). Scan preparation includes the check that a key is scannable.
  Conversion is what remains, so it also holds the calls between the stages. `selectStages.*.*.cost` is the least-squares line over 2, 20 and 100 ids: the fixed
  cost of the pair of queries and the cost per id. Scope validation of a select is a type check without a runtime stage; the checks that
  do run (duplicate output key, duplicate join alias, limit and offset) are part of the builder.
- A stage cell that measures a package internal imports it as `pb-query/<path in src>` (`pb-query/ast/sql`). The variant bundler resolves
  it to the source of the variant, and a variant without it reports the cell as unsupported. The package exports nothing for this.
- `counters` in the deterministic pass count `DynamicModel`/`arrayOf`/`null*` constructions and calls on the app, `$dbx` and native
  query builders (JSVM-to-Go boundary calls), and for Records the `set` calls (`recordSets`), other method calls (`recordReads`) and calls on the
  collection's field list (`fieldReads`). Calls on a transaction app inside `runInTransaction` are counted since the Record work; files
  recorded before `records-baseline.json` leave them out, and they also leave out calls of a chain built in `prepare`.
- Statuses: `ok`; `unsupported` (the variant's bundle has no such fixture, for example the post-0.1.0 API fixtures in 0.1.0 or vanilla stage cells);
  `differing` (rows differ from vanilla, for example pre-D1 nullable scans that return native values). Differing cells are
  timed but never compared as equal.

## GC diagnostic

`npm run gc -w tests/perf -- --name <run>` starts one server per trial with `GODEBUG=gctrace=1` and the inherited `GOGC` (100 when unset).
Options: `--variants`, `--fixtures` [the views fixtures and their stage cells], `--trials` [5], `--operations` [4000], `--scale` [small],
`--resume`, `--max-minutes`, `--into <file in diagnostics/>` (re-measures the chosen fixtures of an existing record with the same scale, operations, trials and `GOGC`: the new cells replace the old ones and a `reMeasured` entry records the run; other sources or another environment need `--re-measure "<reason>"`, see Protocol; `perf --into` does the same for a results file and also stores the load and the discarded trials of the run in its `reMeasured` entry). Each cell runs its operations once unmeasured and then once measured; the collections logged during that
second request belong to it. Variants of one fixture run back to back and rotate by trial.

- Bytes per operation is the sum, over consecutive collections, of the heap at the start of a collection minus the live heap after the
  previous one, scaled to all collections of the request and divided by the operations. Go prints whole MB, so a cell needs several
  collections: with at least 10 in every trial its figures are `measured`, otherwise `estimated`. What is allocated while a collection
  marks counts as live and is left out, so the figures are slightly low for every variant.
- A fixture that writes is prepared and reset once per 100 operations inside the request, so its figures hold that share of both.
- Function-level allocation profiling is not done: it needs a PocketBase built with profiling, and the machine has no Go toolchain.
- A record with another `GOGC` has `diagnosisOnly: true`. It may explain a result; the adoption rule rejects it, and no budget verdict uses it.

## Adoption rule of the select work

`npm run candidate -w tests/perf -- select-<candidate> --targets <fixtures>` reads `results/select-<candidate>.json` (small scale, variants
`before`, `worktree`, `vanilla-native`, `vanilla-plain`) and `results/select-baseline.json`, whose `baseline` and `worktree` are the same
source. It judges p50 and, when `diagnostics/select-<candidate>.json` exists, bytes per operation, and prints the decision that `RESULTS.md`
records. The identical-source bytes of a fixture come from whichever `diagnostics/select-baseline*.json` holds it. `--metric` judges one metric
only: `p50`, `p95` (individual executions) or `bytes`.

- The effect of a fixture is the median over trials of `worktree` / `before` - 1. The identical-source difference is the largest such
  difference, in either direction, between the two identical sources in one trial of the baseline run. Its price: on the full views fixtures a
  p50 change below about 11 to 13 % is neither adopted nor reported.
- A targeted effect smaller than the range of its own trials or than the identical-source difference needs at least 10 trials: the command
  asks for `results/select-<candidate>.more.json` and reads both files.
- Both variants of a pair must have the same number of trials, every value must be positive and finite, and the identical-source difference needs
  at least 5 trials; the command fails otherwise.
- The candidate run, its `.more` and `.rerun` files, the GC record and every re-measured cell must have the same package sources, harness and
  environment, and the timing files the same settings; the command fails otherwise. Files without hashes are compared by the commit of
  their variants and the difference between their bundle sizes; PERF reruns without hashes are not compared. The baseline needs one source
  for both variants (without hashes: the same commit, and bundles that differ only by the length of the source path) and the environment and settings
  of the candidate run, as far as it recorded them. Every record must also be on the small scale with the same row counts; GC records without
  `scaleSettings` are compared by the name of the scale.
- Any other fixture slower at p50 by more than its identical-source difference must be rerun as `results/select-<candidate>.rerun.json`; it
  counts only if the rerun repeats it. A rerun of fewer than 5 trials decides nothing, and the candidate stays pending.
- A metric passes when the median gain over the targeted fixtures is larger than their median identical-source difference, at least 80 % of
  the targeted trials improve, and no slowdown of another fixture is repeated.
- Adopted: either metric passes. A repeated slowdown of another fixture fails both. A target that is itself slower at p50 does not reject the
  candidate; the command names it. Otherwise the change is withdrawn.

The Record work (`records-<candidate>`) uses the same rule and command with `results/records-baseline.json` (d41cca8 twice) as the baseline.

## Runs of the Record work

`record-{create,update,save,tx}[-wide][-native|-none]` are Record writes by operation, schema and `returning` mode (no suffix: plain). The hand-written
version of each returns the same thing. Sources without the `returning` option report the `-native` and `-none` fixtures as unsupported. `record-find-*` are
`createRecords` reads, `record-sql-1` a `createRecordSql` read of one Record.

```sh
npm run perf -- --name records-final --variants baseline=git:d41cca8,worktree,vanilla-native,vanilla-plain --fixtures <every record-* fixture, noop, pk and its stages, rows-100-wide, dbx-exp, adapter-records> --sample-ms 5 --max-load 6 --cold-fixtures pk
npm run report -w tests/perf -- records-final
```

## Final run of the select work

```sh
npm run perf -- --name select-final --variants baseline=git:56b5ec9,worktree,vanilla-native,vanilla-plain --sample-ms 5 --max-load 5
npm run gc -w tests/perf -- --name select-final --variants baseline=git:56b5ec9,worktree,vanilla-native,vanilla-plain --fixtures <every fixture that is not a stage cell, and the stage cells of the views fixtures>
npm run report -w tests/perf -- select-final
```

The targets for `views-100` over `vanilla-plain` are 0.200 ms at p50 and 0.500 ms at the individual p95, at both scales. The report states met or
missed; no test asserts a duration or a met target. A fixture counts as a regression when its median paired change against `baseline` is a slowdown
larger than the identical-source difference of `select-baseline.json`. `bulk-insert-bind`, `json-rows-insert-7` and `in-100` get their own verdict at
p50 and at the individual p95; the lists of slower and faster fixtures compare every fixture except `noop` at p50, stage cells included.

## Adding fixtures

Add the id to `src/fixtures.ts`, the vanilla version to `hooks/vanilla.ts` and the pb-query version to `hooks/pb-query.ts`.
`hooks/pb-query.ts` is bundled for every pb-query variant, so it must only use the 0.1.0 API. `createDbx` is the one call whose
signature differs: sources up to 0.2.1 declare `createDbx(app, dbx)`, newer ones `createDbx(app)`. 0.1.0 calls `dbx.exp()` in its
selects; later sources that declare `dbx`, 56b5ec9 included, never call it. The harness reads the signature in each source and
`openDbx` in `hooks/pb-query.ts` passes `dbx` only where it is declared, so fixtures call `db(ctx)` or `openDbx`, never `createDbx`.

Fixtures that need a newer API live in `hooks/pb-query-next.ts` and are marked `since: "next"` in `src/fixtures.ts`: `record-save` (`update(C, record,
data)`), `json-rows-insert`, `json-rows-update`, `views-100-json` and its stage cells (skipped for sources without `inJson()`), the `~slots` cells, `keyset-bounded`, `derived-count`, `cross-join`, `record-sql-read` and
`dbx-exp`. A variant whose source has `adapters/jsvm/record-sql.ts` (the last of those APIs to land) bundles
`pb-query-next.ts`, which re-exports every `pb-query.ts` fixture; 0.1.0 and the earlier snapshots bundle `pb-query.ts` and
report the newer fixtures as unsupported. The spec checks that exactly those fixtures are unsupported in 0.1.0 and that the
working tree runs every fixture with the rows, statement counts and plans of the vanilla version.

The `sx-*` fixtures reproduce consumer query shapes on the SQLite syntax builders: a NOCASE handle equality with an id exclusion,
a NOCASE `IN`, a NOCASE `BETWEEN` with `GLOB` and a collated `ORDER BY` on the UNIQUE NOCASE index, a join of the FTS5 trigram table
with a table `MATCH` through `createDbx` and through a native `recordQuery` with the joined-scope `dbxExp`, the kind equality
with and without unary plus next to a NOCASE title range, and an `EXISTS` with a level `BETWEEN`. `sx-search-prefix` and
`sx-search-contains` combine the conditions of one song-search page: a published flag, a `LIKE` title prefix or an FTS5 join
with `MATCH`, unary plus on the kind, a `(released, id)` keyset, an `EXISTS` over parts with level `>=`/`<=`, and a
`LIMIT` of one page plus one row; the native Record FTS join also carries unary plus on the kind. Their arguments are in
`hooks/shared.ts`. `pb-query-next.ts` holds the pre-feature versions (``sql`...` `` templates and `dbx.exp` strings), so 0.4.0 bundles and
runs them; a source whose `src/sql.ts` exports `collate` bundles `hooks/pb-query-sqlite.ts` instead, which keeps every next
fixture and replaces the `sx-*` ones with the native builders (`collate`, `glob`, `match`, `unaryPlus`, `between`, joined-scope
`dbxExp`). `specs/variants.spec.ts` builds the 0.4.0 (`git:c823afc`) and working-tree bundles and checks which versions each
carries. To time them, run `npm run perf -- --name <run> --variants 0.4.0=git:c823afc,worktree,vanilla-native,vanilla-plain --fixtures <sx ids> --cold-fixtures pk --scales small`.

The 0.4.0 bundle runs the `sx-*` fixtures as hand-written `sql`/`dbx.exp` strings and the working tree as the native
builders, so their allocation differs by what building and compiling a condition costs, not by a change of one API. In the
JSVM `sx-search-fts-records` allocates about 48 KB per operation with three `dbxExp` calls against about 29 KB with three
`dbx.exp` strings; the same `dbxExp` API in `dbx-exp` allocates about 106 KB in the working tree against about 114 KB in
0.4.0 (`diagnostics/sx-gc-final.json`, `diagnostics/dsl-gc-compare.json`, both with `--operations 20000`).

The vanilla `record-create` resolves the collection with `findCachedCollectionByNameOrId`, as pb-query's `create` does since
R8, so the working tree runs one statement like vanilla. 0.1.0 still runs the extra `_collections` SELECT; the spec allows exactly
that one difference.

`bulk-insert-json` compares two ways to write the same rows, not two implementations of one statement: pb-query binds 140 values,
the vanilla text 81 (one shared timestamp, a literal `kind`). `json-rows-insert` writes six columns. For equal work use the controls
`bulk-insert-bind` (same statement text and 140 bindings on both sides) and `json-rows-insert-7` (the same 20 rows x 7 columns in one
binding); the spec compares the rows both leave in the table.

## Results

`results/` holds `baseline-0.1.0.json` (0.1.0, working tree and vanilla before the D1 fix), then `post-d1.json`, the PERF
candidate runs under `results/candidates/` and `final.json` (0.1.0, working tree and vanilla with every fixture); these use timing protocol 1. `final-v2.json` is the current
final run (timing protocol 2: 0.1.0, post-D1, working tree and vanilla in the same trials). `bulk-attribution`, `bulk-confirm`,
`views-attribution` (and `-2`, `-3`), `views-loop`, `fixed-cost` and `perf4-recheck` hold the A/B runs behind its decisions, and `compact-values`, `exact-json-rows` and `plain-array` the changes after it. `select-baseline.json` is the baseline of the select work: commit 56b5ec9 twice (`baseline`, `worktree`) and vanilla. The other `select-*.json` files are its candidate runs (`.more` and `.rerun` extend one), and
`select-final.json` is its final run: 56b5ec9 (`baseline`), the final source (`worktree`) and vanilla.
`records-*.json` are the runs of the Record work: `records-baseline.json` (d41cca8 twice), the candidate runs `records-cache*` and `records-final.json`. `records-cache-3.json` holds the reads of the final source; `records-final.json` predates its cache key and option check.
`diagnostics/` holds the GC records, apart from the timing results because they do not satisfy their contract. `RESULTS.md` summarises them. The spec rejects a results file that lacks the environment, at least 5 trials of at
least 200 warm samples per ok cell, stage costs, plans, or a PK statement count of 1, and checks that the baseline and
post-D1 runs were recorded before every later file.
