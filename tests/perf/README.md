# pb-query perf harness

Measures pb-query inside a real PocketBase 0.40.6 JSVM against hand-written vanilla dbx on the same data, SQL meaning,
parameters, statement count, scan types and return shape. The fixtures use an independent virtual schema
(`pf_owners`, `pf_items`, `pf_events`, `pf_tokens`); no consumer collection or rule is reproduced.

## Commands

| Command | What it does |
|---|---|
| `npm run test:integration -w tests/perf` | Deterministic check (part of `npm test`): every fixture once per variant on a `--dev` server; asserts equal rows, equal statement counts from the `--dev` SQL log and equal `EXPLAIN QUERY PLAN` between pb-query and vanilla, lists what 0.1.0 cannot express, and validates every file in `results/`. Never asserts a duration. |
| `npm run perf -- --name <run>` | Timing run. Writes `results/<run>.json` when the run satisfies the results contract, otherwise `.build/<run>.json` with the list of problems. |
| `npm run report -w tests/perf -- final-v2` | Renders the tables of a protocol 2 run, which holds its own `post-d1` variant, between the paired-report markers of `RESULTS.md`; checked by the spec like the row below. |
| `npm run report -w tests/perf -- <final run> <post-d1 run>` | Renders the budget, post-D1 regression and cold tables from `results/<final run>.json` and `results/<post-d1 run>.json` and writes them between the report markers of `RESULTS.md`. The spec re-renders them and fails when `RESULTS.md` differs, so the tables are never edited by hand. |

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
- `--max-load <n>` waits before every timing trial until the one-minute load average is below `n`.
- `--resume` continues an interrupted run with the same options from `.build/<run>.partial.json`; `--max-minutes <n>` stops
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
- `counters` in the deterministic pass count `DynamicModel`/`arrayOf`/`null*` constructions and calls on the app, `$dbx` and native
  query builders (JSVM-to-Go boundary calls). Calls made on a transaction app inside `runInTransaction` are not counted.
- Statuses: `ok`; `unsupported` (the variant's bundle has no such fixture, for example the post-0.1.0 API fixtures in 0.1.0 or vanilla stage cells);
  `differing` (rows differ from vanilla, for example pre-D1 nullable scans that return native values). Differing cells are
  timed but never compared as equal.

## Adding fixtures

Add the id to `src/fixtures.ts`, the vanilla version to `hooks/vanilla.ts` and the pb-query version to `hooks/pb-query.ts`.
`hooks/pb-query.ts` is bundled for every pb-query variant, so it must only use the 0.1.0 API. Fixtures that need a newer
API live in `hooks/pb-query-next.ts` and are marked `since: "next"` in `src/fixtures.ts`: `record-save` (`update(C, record,
data)`), `json-rows-insert`, `json-rows-update`, `views-100-json` (skipped for sources without `inJson()`), `keyset-bounded`, `derived-count`, `cross-join`, `record-sql-read` and
`dbx-exp`. A variant whose source has `adapters/jsvm/record-sql.ts` (the last of those APIs to land) bundles
`pb-query-next.ts`, which re-exports every `pb-query.ts` fixture; 0.1.0 and the earlier snapshots bundle `pb-query.ts` and
report the newer fixtures as unsupported. The spec checks that exactly those fixtures are unsupported in 0.1.0 and that the
working tree runs every fixture with the rows, statement counts and plans of the vanilla version.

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
`views-attribution` (and `-2`, `-3`), `views-loop`, `fixed-cost` and `perf4-recheck` hold the A/B runs behind its decisions, and `compact-values`, `exact-json-rows` and `plain-array` the changes after it. `RESULTS.md` summarises them. The spec rejects a results file that lacks the environment, at least 5 trials of at
least 200 warm samples per ok cell, stage costs, plans, or a PK statement count of 1, and checks that the baseline and
post-D1 runs were recorded before every later file.
