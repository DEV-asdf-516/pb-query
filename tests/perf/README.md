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
| `npm run sdk-cost -w tests/perf -- --name <run>` | Cost of the `pb-query/sdk` factories over the same client calls written by hand, in Node on a stub client (see SDK adapter cost). Writes `sdk-results/<run>.json`, or the file of `--out`. |
| `npm run gc -w tests/perf -- --name <run>` | GC diagnostic: collections and allocated bytes per operation from the Go GC log. Writes `diagnostics/<run>.json`; it times nothing. |
| `npm run candidate -w tests/perf -- select-<candidate> --targets <fixtures> [--metric p50\|p95\|bytes]` | Applies the adoption rule of the select work (below) to `results/select-<candidate>.json`. |
| `npm run fts-budget -w tests/perf -- <run> [--gc <diagnostics run>]` | Computes the FTS budget rows and the break-even reuse count from `results/<run>.json` and `diagnostics/<run>.json` (or `--gc`); see "FTS Record budget". It measures nothing. |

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
  recorded before `records-baseline.json` leave them out, and they also leave out calls of a chain built in `prepare`. The committed files
  also leave out the Records of finders other than `findRecordById` and `findRecordsByFilter`, the global `$dbx` and `recordQuery()` builders.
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
JSVM `sx-search-fts-records` allocates 52,011 bytes (50.8 KiB) per operation with three `dbxExp` calls against 29,562 bytes (28.9 KiB)
with three `dbx.exp` strings; the same `dbxExp` API in `dbx-exp` allocates 110,565 bytes (108.0 KiB) in the working tree against
119,378 bytes (116.6 KiB) in 0.4.0. These are the stored medians of `bytesPerOperation` in `diagnostics/sx-gc-final.json` and
`diagnostics/dsl-gc-compare.json` (both `--operations 20000`, `GOGC=100`, every figure `measured`).

## FTS Record budget

The FTS Record ids reproduce `sx-search-fts-records` (same `sxFtsQuery(i)`/`sxKind(i)` inputs, `ORDER BY id`, `LIMIT 10`, native Records):
`fts-records-2` puts the `MATCH` and kind conditions in one `dbxExp` WHERE (2 expressions), `fts-records-prepared` binds three
module-level `prepareDbxExp` plans, `fts-records-prepared-2` binds two (join and combined search; the evaluated path), and
`fts-records-prepare-each` prepares both plans inside every operation. The stage cells `fts-records~build`, `fts-records~compile`,
`fts-records~exp`, `fts-records-prepared-2~prepare` and `fts-records-prepared-2~bind` run no query. 0.4.0 bundles `pb-query-next.ts`,
where every non-stage id is the run function of `sx-search-fts-records` itself, the manual path of three hand-written `dbx.exp`
fragments in one chain, so the 0.4.0 cell of the same id is the fixed denominator ("manual `dbx.exp` x3"); `fts-records~exp` builds
the same three fragments without a query. `pb-query-sqlite.ts` leaves every new id out, so `before` reports them unsupported. A source
whose `src/jsvm.ts` exports `prepareDbxExp` bundles `hooks/pb-query-prepared.ts`, which keeps every sqlite fixture and adds the new ids.
Its full searches build the query in one chain with the fragments made in place, as `sx-search-fts-records` does, which keeps its three
`dbxExp` calls. Every search runs one statement with `ORDER BY id` and `LIMIT 10`.

```sh
npm run perf -- --name <run> --variants 0.4.0=git:c823afc,before=git:2fc7ac2,worktree,vanilla-native,vanilla-plain --fixtures sx-search-fts-records,fts-records-2,fts-records-prepared,fts-records-prepared-2,fts-records-prepare-each,fts-records~build,fts-records~compile,fts-records~exp,fts-records-prepared-2~prepare,fts-records-prepared-2~bind --scales small --max-load 2 --cold-fixtures pk,fts-records-prepared-2
GOGC=100 npm run gc -w tests/perf -- --name <run> --variants 0.4.0=git:c823afc,before=git:2fc7ac2,worktree,vanilla-native --fixtures sx-search-fts-records,fts-records-2,fts-records-prepared,fts-records-prepared-2,fts-records-prepare-each --operations 20000
npm run fts-budget -w tests/perf -- <run>
```

`fts-budget` reads one timing file and one GC record and prints one row per comparison:

| row | candidate | denominator | limits |
|---|---|---|---|
| budget | `fts-records-prepared-2` worktree | `fts-records-prepared-2` 0.4.0 | KiB/op 1.22, batch p50 1.10, batch p95 1.09 |
| R1 | `sx-search-fts-records` worktree | `sx-search-fts-records` before | none |
| combined WHERE | `fts-records-2` worktree | `sx-search-fts-records` worktree | none |
| prepare (3) | `fts-records-prepared` worktree | `sx-search-fts-records` worktree | none |
| prepare (2) | `fts-records-prepared-2` worktree | `fts-records-2` worktree | none |

- Every ratio is the median over trials of the per-trial ratio candidate / denominator. Batch p50 and p95 are `percentile(elapsedMs, q) / batch`
  of each trial and single p95 is `percentile(singleUs, 0.95)`, recomputed from the samples; the rounded trial `p50Ms`/`p95Ms` are not inputs.
  KiB/op is recomputed per trial from `heapMb`, the collection count and `operations` with the `parseGcTrace` formula, without its rounding to
  whole bytes. Nothing is rounded before a ratio is compared with a limit (`<=` is met); rounding is for display only.
- Single p95 is reported for every row without a limit.
- No verdict without valid files: the timing file must pass `validateResults` (cold samples of every pb-query variant included, hence
  `pk` in `--cold-fixtures`, because `before` has no prepared fixture) and use protocol 2; the GC record must run with `GOGC=100`.
  Every compared timing cell needs at least 5 trials of at least 200 batch and 200 single samples each, and every GC cell at least 5
  `measured` trials of at least 10 collections each.
- The two sides of a row, and D, W and E of the break-even, must come from one run in each file (`reMeasured` entries included), so their
  trials are paired, and the timing and GC cells of each fixture must have the same package sources of the row's variants, harness, PocketBase,
  Node, OS, CPU, Go settings and scale (`identityOfCells`, with an absent value counting as a difference).
- A row is missing, with its reasons, for any of the above, an absent, unsupported or differing cell, differing trial counts or a value that
  is not positive and finite. A missing budget row has no verdict: the target stays open. The figures are still printed, as diagnosis only,
  under a line that says the verdict is withheld. Ratios are printed with six decimals, so a ratio just over a limit does not read as the limit.
- Break-even reuse: D, W and E are the mean ms/op (total time over total operations) of `fts-records-2`, `fts-records-prepared-2` and
  `fts-records-prepare-each` in the working tree. P = E - W is the cost of preparing both plans without counting the query, bind and `dbx.exp`
  twice; the count is ceil(P / (D - W)) when D > W, otherwise "not demonstrated". The KiB/op of `fts-records-prepare-each` is printed with it.
  D, W and E need the same trial count, and a P that is not positive (preparing per operation measured no slower than the warm plan)
  leaves the count missing: the preparation cost is then within the noise, not negative.
  `fts-records-prepared-2~prepare` is a breakdown figure only.
- Cold cost: the cold samples of `fts-records-prepared-2` hold the module load (`requireMs`), the first request (`opMs`, `httpMs`) and whether a
  second request evaluated the bundle again (`secondEvaluatedNow`); the warm cells prepare their plans once per JSVM runtime, outside the timed section.
  Loading the prepared bundle prepares all four module-level plans (`JOIN`, `MATCH`, `KIND`, `SEARCH`), so its `requireMs` is the cost of the whole
  bundle with four plans, not of the two the evaluated path binds. The `pk` cold samples are the common reference of every variant.

R1, the internal changes to the existing three-`dbxExp` path, was measured change by change against `before` on `sx-search-fts-records`
(Linux VM, Node 24.24.0, PocketBase 0.40.6, `GOGC=100`, 10 trials each). Not freezing the already frozen nodes again in
`condition()`/`withNode()` cut KiB/op by 1.97 % (9 of 10 trials improved); rendering `dbxExp()` through the renderer without the
`compileCondition()` result object cut it by 2.77 % (9 of 10). Both stay under the 10 % target and inside the 3.25 % same-source GC
spread, so both are reverted: `condition()`/`withNode()` freeze as in `2fc7ac2` and `dbxExp()` renders through `compileCondition()`
again, and the R1 row measures the feature without them.

### Recorded run: `review-r2-fts`

`results/review-r2-fts.json` and `diagnostics/review-r2-fts.json` are the timing and GC files of the final measurement (Linux VM,
Node 24.24.0, PocketBase 0.40.6, SQLite 3.53.4, `GOGC=100`, 5 trials, harness `98b6dd0a…`). `worktree` is tree `42a49d6` with package
source `7c227b27…`, `before` is `2fc7ac2` (`36280c79…`) and `0.4.0` is `c823afc` (`84eb9e4d…`). The later slot check of the
`pb-query/sdk` `options.extra` fields changes the package source hash but not the measured bundles: no hook imports `pb-query/sdk`.
`npm run fts-budget -w tests/perf -- review-r2-fts` prints:

| row | KiB/op | batch p50 | batch p95 | single p95 (no limit) | missing |
|---|---:|---:|---:|---:|---|
| budget: prepared (2) / 0.4.0 manual | 1.103624 (met, <= 1.22) | 1.068256 (met, <= 1.1) | 1.062087 (met, <= 1.09) | 1.019355 | - |
| R1: DSL (3) worktree / before | 1.026603 | 1.044678 | 1.015075 | 0.936080 | - |
| combined WHERE: DSL (2) / DSL (3) | 1.011171 | 0.964482 | 0.935298 | 1.090361 | - |
| prepare (3): prepared (3) / DSL (3) | 0.715952 | 0.813401 | 0.763395 | 0.740516 | - |
| prepare (2): prepared (2) / DSL (2) | 0.600638 | 0.786382 | 0.782592 | 0.664365 | - |

Break-even: D 0.479467 ms, W 0.371405 ms, E 0.631067 ms, P 0.259662 ms, reuse 3; `fts-records-prepare-each` allocates 94.2 KiB/op.

- The budget is met on all three ratios. In absolute terms `fts-records-prepared-2` allocates 32,490 bytes (31.7 KiB) per operation
  against 29,342 bytes (28.7 KiB) for the manual path of 0.4.0 (stored medians of `bytesPerOperation`).
- The R1 row (1.026603, 1.044678, 1.015075) stays inside the same-source spread of the R1 experiments, 3.25 % for KiB/op, 5.37 % for
  batch p50 and 16.84 % for batch p95, measured with the same harness. With both R1 changes reverted it shows no demonstrated change of
  the existing three-`dbxExp` path.
- A plan pays for itself after 3 operations in one JSVM runtime; preparing it in every operation is the slowest path measured.

Warm, median across trials of the per-trial figures, µs per operation:

| Fixture | Variant | Batch p50 | Batch p95 | Single p95 |
|---|---|---:|---:|---:|
| `sx-search-fts-records` | 0.4.0 | 337.286 | 437.429 | 473.000 |
| `sx-search-fts-records` | before | 465.667 | 609.667 | 696.000 |
| `sx-search-fts-records` | worktree | 483.731 | 635.538 | 664.000 |
| `fts-records-2` | 0.4.0 | 345.708 | 447.962 | 450.000 |
| `fts-records-2` | worktree | 469.000 | 593.000 | 724.000 |
| `fts-records-prepared` | 0.4.0 | 343.929 | 441.037 | 528.000 |
| `fts-records-prepared` | worktree | 377.967 | 500.840 | 492.000 |
| `fts-records-prepared-2` | 0.4.0 | 350.393 | 439.125 | 456.000 |
| `fts-records-prepared-2` | worktree | 370.462 | 462.385 | 474.000 |
| `fts-records-prepare-each` | 0.4.0 | 362.643 | 513.458 | 495.000 |
| `fts-records-prepare-each` | worktree | 587.773 | 897.636 | 850.000 |

The 0.4.0 cells of every id run the manual three-`dbx.exp` search. Cold, median of 5 fresh servers, ms; the worktree `requireMs` of
`fts-records-prepared-2` includes preparing the four module-level plans:

| Fixture | Variant | Require | First operation | First HTTP | Second request evaluated the bundle again |
|---|---|---:|---:|---:|---:|
| `pk` | 0.4.0 | 15.000 | 0.890 | 21.024 | 0 of 5 |
| `pk` | before | 19.000 | 0.931 | 27.818 | 0 of 5 |
| `pk` | worktree | 21.000 | 0.793 | 25.484 | 0 of 5 |
| `fts-records-prepared-2` | 0.4.0 | 16.000 | 1.187 | 22.344 | 0 of 5 |
| `fts-records-prepared-2` | worktree | 21.000 | 1.222 | 26.348 | 0 of 5 |

Three existing fixtures read slower in the first review run (`sx-handle-in` single p95, `sx-handle-eq` single p95, `sx-search-contains`
batch p95), with the same SQL, plans and counters. The time-calibrated warmup of the harness gives each variant different inputs, so
they were measured again with a diagnostic copy of the harness (`66b84271…`, not in this repository) that fixes the inputs: 24 warmup
batches, then 200 batches and 200 singles on the same consecutive inputs for every variant (input traces matched in all 180
observations), and GC warmed on inputs 0 to 3,999 and measured on 4,000 to 7,999. 10 trials of `before` against `worktree`, with
`before` measured twice (`baseline`, `baseline-repeat`) as the same-source control:

| Fixture | Metric | worktree / before | Slower trials | Same-source control slower | Same-source spread |
|---|---|---:|---:|---:|---:|
| `sx-search-contains` | batch p50 | 1.064947 | 9/10 | 5/10 | 16.18 % |
| `sx-search-contains` | batch p95 | 1.087544 | 7/10 | 5/10 | 42.72 % |
| `sx-search-contains` | single p95 | 0.974597 | 5/10 | 4/10 | 32.76 % |
| `sx-search-contains` | KiB/op | 1.016908 | 9/10 | 1/10 | 1.81 % |
| `sx-handle-in` | batch p50 | 0.988034 | 4/10 | 6/10 | 14.19 % |
| `sx-handle-in` | batch p95 | 0.934136 | 4/10 | 7/10 | 25.41 % |
| `sx-handle-in` | single p95 | 1.307812 | 8/10 | 6/10 | 32.33 % |
| `sx-handle-in` | KiB/op | 1.015960 | 6/10 | 4/10 | 3.47 % |
| `sx-handle-eq` | batch p50 | 1.063504 | 6/10 | 5/10 | 21.98 % |
| `sx-handle-eq` | batch p95 | 1.225874 | 8/10 | 5/10 | 71.07 % |
| `sx-handle-eq` | single p95 | 1.009498 | 6/10 | 6/10 | 61.82 % |
| `sx-handle-eq` | KiB/op | 1.012886 | 7/10 | 4/10 | 4.87 % |

Every ratio stays inside its same-source spread, so no regression is demonstrated and no change was reverted for it. Two figures
still lean one way: `sx-search-contains` is slower in 9 of 10 trials on batch p50 (+6.5 %) and allocates more in 9 of 10 (+1.7 %),
where the control is slower in 5 and 1 of 10, a small consistent cost below the spread threshold whose cause is not identified;
`sx-handle-in` single p95 is slower in 8 of 10 against 6 of 10 for the control.

The vanilla `record-create` resolves the collection with `findCachedCollectionByNameOrId`, as pb-query's `create` does since
R8, so the working tree runs one statement like vanilla. 0.1.0 still runs the extra `_collections` SELECT; the spec allows exactly
that one difference.

`bulk-insert-json` compares two ways to write the same rows, not two implementations of one statement: pb-query binds 140 values,
the vanilla text 81 (one shared timestamp, a literal `kind`). `json-rows-insert` writes six columns. For equal work use the controls
`bulk-insert-bind` (same statement text and 140 bindings on both sides) and `json-rows-insert-7` (the same 20 rows x 7 columns in one
binding); the spec compares the rows both leave in the table.

## feature_006 comparisons

`COMPARISONS` in `src/fixtures.ts` lists five comparisons with their run name, variants and fixtures. The units of the feature
deliver the fixtures, the variant selection and the report. They do not measure anything, and `npm test` runs no timing. After
the feature is done, run the commands on a copy of the worktree with the protocol 2 defaults (5 paired trials, 200 batches and
200 individual executions per trial):

```sh
npm run perf -- --name f006-context --variants worktree,vanilla-native,vanilla-plain --fixtures adapter-dbx,adapter-records,context-single-adapter,context-single-context,context-repos-per-call,context-repos-reused,context-tx-per-call,context-tx-reused --cold-fixtures pk
npm run perf -- --name f006-package --variants 42683cc,worktree,vanilla-native,vanilla-plain --fixtures <the record-find-1/-1-wide/-100/-100-wide reads and every record-{create,update,save,tx} write of each schema and returning mode> --cold-fixtures pk
npm run perf -- --name f006-porting --variants worktree,vanilla-native,vanilla-plain --fixtures port-detail-before,port-detail,port-rename-tx-before,port-rename-tx --cold-fixtures pk
npm run perf -- --name f006-fts --variants 42683cc,worktree,vanilla-native,vanilla-plain --fixtures sx-search-fts-records,fts-records-2,fts-records-prepared-2,fts-records-prepare-each,fts-records-prepared-2~prepare,fts-records-prepared-2~bind --cold-fixtures pk,fts-records-prepared-2
npm run perf -- --name f006-record-sql --variants 42683cc,worktree,vanilla-native,vanilla-plain --fixtures record-sql-1,record-sql-1-global --cold-fixtures pk
npm run report -w tests/perf -- feature-006
```

`npm run report -w tests/perf -- feature-006` regenerates all five comparison tables from their separate raw JSON files between the
`feature-006-report` markers of `RESULTS.md`. An optional run name renders just that run for inspection. The report lists paired trials,
batch p50/p95, individual p95, and the difference and ratio against each cell's reference.
It also lists statement counts and the call counters of the check pass. Unsupported, non-equivalent and within-noise cells are
listed apart from the timed ones.

- **context-cost**: `context-single-adapter` against `context-single-context` covers a request with one adapter.
  `context-repos-per-call` against `context-repos-reused` covers two repository calls in one request. `context-tx-per-call`
  against `context-tx-reused` covers the same calls in `runInTransaction`, where both paths use `txApp`. `adapter-dbx` and
  `adapter-records` hold the adapter creation alone.
- **package-change**: the preset `42683cc` (`git:42683cc`, the 0.5.0 release) against the candidate (`worktree`) and the native
  path (`vanilla-native`). The fixtures are single and 100-row reads and the create, id update, loaded-Record save and
  transaction writes, on the narrow and wide schemas, per returning mode.
- **consumer-porting**: synthetic fixtures, marked `synthetic: true` in `src/fixtures.ts` and therefore in the results file and
  the report. No bwr_portal or dazbee source is readable from the worktree. `port-*-before` is the call shape before porting
  (an adapter created inside each call, the `detail` and `record-tx` fixtures). `port-*` is the same work through the Context
  the service passes. Real porting cost and its reproduction stay unverified.
- **fts-path**: `dbxExp` per call (`fts-records-2`), the reused plan (`fts-records-prepared-2`) and a plan prepared per call
  (`fts-records-prepare-each`), with the prepare and bind stages. The `review-r2-fts` thresholds and `npm run fts-budget` keep
  their own denominators and apply only to that recorded comparison.
- **record-sql-signature**: `record-sql-1` passes `$dbx`, and `record-sql-1-global` calls `createRecordSql(app)`, which reads
  `$dbx` itself. The harness defines `RECORD_SQL_OPTIONAL_DBX` from the source text. 42683cc lacks that overload, so it reports
  `record-sql-1-global` as unsupported.

Sources that export `createContext` and `prepareDbxExp` (42683cc and the working tree) bundle `hooks/pb-query-feature.ts`. It
extends `hooks/pb-query-prepared.ts` with these fixtures, so every earlier fixture runs unchanged. Each new id runs the statements
of an existing fixture, so both vanilla variants now bundle `hooks/vanilla-feature.ts`. It reuses those vanilla fixtures under the
new ids (`VANILLA_PLAIN` picks the native or plain form), and the equivalence spec compares them like every other fixture. Older records (`records-final`, `records-cache-3`, `review-r2-fts`) are not measurements of these
comparisons.

## Calls beyond the hand-written code

The check pass counts every call on the app, `$dbx`, query builders (those a finder hands to its callbacks included), constructors, and
the Records of every finder and expand with their collection's field list. The counts by object and method, such as `record.collection`
or `txApp.isTransactional`, are the `calls` of a check cell. They are for the specs and are not stored; results keep the totals in `counters`.
`specs/equivalence.spec.ts` and `specs/data-api.spec.ts` need pb-query to make exactly the calls of the hand-written fixture plus the
ones they list for it. A call too many fails, also when another one is missing and the total stays the same. `ALLOWED` in
`src/harness.ts` holds the only cases:

| Case | Calls | Why |
| --- | --- | --- |
| 1 | `collection()` of a Record that a call checks | Refuses a Record of another collection; `findByToken()` checks the one it finds |
| 2 | One `isNew()` for `update` and `delete` of a Record | Refuses a Record that is not saved yet |
| 3 | `collection()`, `fields`, `getByName()` and `isMultiple()`, once per query and expand step | Whether the relation is a list |
| 4 | The live field list with `getHidden()`, `getName()`, `type()` and `isMultiple()`, once per query and collection of a whole read | Leaves out fields that are hidden now, as 0.6.0 does |
| 5 | The live declaration of a selected `dynamicCollection()` field, once per query and field, and once per `getField()` call | The declaration does not say how to read it |

The number of SQL statements is always equal. `createDbx()` runs a compiled select with one `newQuery()` and one `bind()` where the hand-written
fixtures chain the query builder; that is never more calls, and the equivalence spec compares it as such.

## JSVM data API

The `data-*` fixtures run the JSVM calls added after 0.6.0 next to the native calls written by hand: the finders, `expand`, `canAccess`,
live metadata, filters with the whole grammar, `getField`/`setField`, `build`, `load`, `validate`, `save`, `delete`, `createAuthRecords` and
`createUnsafeRecords`. Sources whose `src/jsvm.ts` exports `createUnsafeRecords` bundle `hooks/pb-query-data-api.ts`, which extends
`hooks/pb-query-feature.ts`; others, be0611d included, report the new ids as unsupported. `hooks/vanilla-data-api.ts` holds the native side, which
`hooks/vanilla.ts` registers, and the `prepare`, `reset` and `verify` both sides use.

- `specs/data-api.spec.ts` compares rows, SQL text, plans and call counts. Times that PocketBase generates are masked.
- Like pb-query, the native side saves with a plain `app.save`. Which other calls pb-query may make is under "Calls beyond the
  hand-written code".
- `dbExport` has no fixture, because the counted app cannot be passed to it.
- Reading live metadata and compiling a filter run no SQL. The metadata fixtures therefore read one record too, and
  `data-filter-grammar~compile`, `data-filter-operands~compile` and `data-access-rule~compile` hold the compile alone.
- `pf_files`, its view `pf_file_views` and the linked auth data of the test superuser are created by the first fixture that needs them.

`RESULTS.md` has the first times (`data-api-reviewed`). To time them again on an idle machine, with the protocol 2 defaults:

```sh
npm run perf -- --name data-api --variants worktree,vanilla-native,vanilla-plain --fixtures <every data-* id> --max-load 2 --cold-fixtures pk
npm run perf -- --name data-api-main --variants be0611d=git:be0611d,worktree,vanilla-native,vanilla-plain --fixtures <the ids be0611d supports> --max-load 2 --cold-fixtures pk
```

## SDK adapter cost

`npm run sdk-cost -w tests/perf -- --name <run>` measures `createRecords`, `createAuth`, `createBatch`, `createFiles`, `createRealtime` and
`createCollections` of `pb-query/sdk`. The SDK runs in browsers and Node, so this is a Node program of its own: `src/sdk-cost.ts` holds every
case, the JSVM harness none, and its files are no results of `npm run perf`.

- It builds and packs `packages/pb-query` and loads the packed files. A case calls a factory method on a stub client; its counterpart makes the
  same client calls by hand, with a hand-written filter and options. `specs/sdk-cost.spec.ts` checks that both make the same calls with equal
  arguments and settle to equal results, and that a small run writes its report. It asserts no time.
- Options: `--trials` [5, at least 5], `--samples` [200 per side and trial], `--sample-ms` [5], `--warmup-ms` [200], `--out <file>`.
- Both sides are warmed up and use the same number of operations per sample. The side that runs first alternates by trial and by sample, and
  asynchronous methods are awaited.
- The file holds the milliseconds of every sample, p50 and p95 per trial and their medians in microseconds per operation, the medians of the
  paired differences (`overhead`), the versions and the commit, tree, source, package and program hashes.
- The figure covers building and compiling the query, copying options and picking metadata. It does not cover the SDK itself, JSON, the network
  or the server: the stub answers with settled promises. The adapter is created once, outside the timed call, except for `createBatch`,
  which a batch starts with. HTTP and SSE counts are compared against a real server by the SDK specs of `tests/integration`.

## Results

`results/` holds `baseline-0.1.0.json` (0.1.0, working tree and vanilla before the D1 fix), then `post-d1.json`, the PERF
candidate runs under `results/candidates/` and `final.json` (0.1.0, working tree and vanilla with every fixture); these use timing protocol 1. `final-v2.json` is the current
final run (timing protocol 2: 0.1.0, post-D1, working tree and vanilla in the same trials). `bulk-attribution`, `bulk-confirm`,
`views-attribution` (and `-2`, `-3`), `views-loop`, `fixed-cost` and `perf4-recheck` hold the A/B runs behind its decisions, and `compact-values`, `exact-json-rows` and `plain-array` the changes after it. `select-baseline.json` is the baseline of the select work: commit 56b5ec9 twice (`baseline`, `worktree`) and vanilla. The other `select-*.json` files are its candidate runs (`.more` and `.rerun` extend one), and
`select-final.json` is its final run: 56b5ec9 (`baseline`), the final source (`worktree`) and vanilla.
`records-*.json` are the runs of the Record work: `records-baseline.json` (d41cca8 twice), the candidate runs `records-cache*` and `records-final.json`. `records-cache-3.json` holds the reads of the final source; `records-final.json` predates its cache key and option check.
`review-r2-fts.json` is the FTS Record budget run of the prepared plans (see "Recorded run: `review-r2-fts`").
`diagnostics/` holds the GC records, apart from the timing results because they do not satisfy their contract. `RESULTS.md` summarises them. The spec rejects a results file that lacks the environment, at least 5 trials of at
least 200 warm samples per ok cell, stage costs, plans, or a PK statement count of 1, and checks that the baseline and
post-D1 runs were recorded before every later file.
