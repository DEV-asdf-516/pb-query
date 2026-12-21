# PocketBase data API coverage

This private workspace holds the support matrix of pb-query against PocketBase 0.40.6 and the JavaScript SDK 0.29.0.

| File | Content |
|---|---|
| `pocketbase-data-api.json` | The matrix: one entry per grammar item, method overload, option and return form |
| `sources/sdk.json` | Public members and overloads, extracted from the installed SDK declaration file |
| `sources/jsvm.json` | Public members and overloads of the core models, extracted from the `types.d.ts` a PocketBase binary writes |
| `sources/grammar.json` | Items no declaration lists, with file and line in the tagged sources |
| `sources/meta.json` | Tags, commits, the SHA-256 of the binary and the integrity hash of the SDK |
| `baseline-ids.txt` | Every ID the matrix had at the start; `OUT_OF_SCOPE` marks those that started outside the scope |
| `REPORT.md` | Generated counts, open entries and excluded IDs |

`npm run test:unit -w tests/data-api-coverage` checks the matrix. `tests/integration/specs/data-api-snapshot.spec.ts` compares
`sources/jsvm.json` and the hash with the running binary.

## Giving an entry evidence

1. Put `[api:<ID>]` in the title of the `it` or `test` that proves the entry. Several tags per title are allowed. An unknown
   ID fails the check. Skipped and todo tests do not count.
2. The directory decides what a test proves:

   | Tests | Evidence |
   |---|---|
   | `packages/pb-query/tests/*types.test.ts` | type |
   | other `packages/pb-query/tests/*.test.ts` | compile or unit |
   | `tests/integration/specs/*.spec.ts` | real PocketBase next to the native call |
   | `packages/pb-eslint/tests/*.test.ts` | lint rule |
   | `tests/perf/specs/*.spec.ts` | call counts, only when named in `evidence.performance` |

3. For an entry with `"executes": true`, name the test that compares the number of calls, statements or requests with native in
   `evidence.performance` as `file#title`, the title without its tags. That test needs the entry's tag too.
4. Set `dsl` and `status`, and remove `reason` when the status is `SUPPORTED_VERIFIED`.
5. Run `npm run report -w tests/data-api-coverage`. It writes `evidence.type` and `evidence.behavior` from the tags and
   `REPORT.md` from the matrix.

`relatedTests` links untagged tests that cover part of an entry. They support no status.

## Statuses

| Status | Needs |
|---|---|
| `SUPPORTED_VERIFIED` | A DSL entry that is no raw string and not the `filter` or `sql` tag, and a type, a unit and a runtime test; a call-count test when the entry executes. An entry that only lint covers needs a lint test instead |
| `PARTIAL` | A DSL entry and a reason that names the missing part |
| `UNVERIFIED` | A DSL entry and a reason that names what has not run |
| `MISSING` | No DSL entry, and a reason |
| `OUT_OF_SCOPE` | One of the exclusions of the goal in `exclusion` |

A `refused-` ID is a combination native refuses. It needs the native error in `nativeError`, and its tests are negative ones that
compare with that error.

## Changing the denominator

Every snapshot item has exactly one entry with the same ID and text. An overloaded member has one ID per overload, `#1`, `#2` and so
on. `npm run snapshot -w tests/data-api-coverage -- <pb_data/types.d.ts>` rewrites both extracted snapshots; add the entries it
brings by hand. A new grammar item goes into `sources/grammar.json` with the line of the tagged source.

An ID of `baseline-ids.txt` never disappears. Moving one out of scope needs a decision of the user, named in `userDecision`. The check accepts only a decision that `sources/user-decisions.json` records and that lists the entry.

## Completion gate

`tests/completion.test.ts` runs `checkMatrix(data, { completionGate: true })` in `test:unit`, so `npm test` fails while an entry in scope is
`MISSING`, `PARTIAL` or `UNVERIFIED`, and names it. The gate only reads the matrix. An entry that cannot be proven stays open and is
reported; no status, scope or evidence rule is loosened to pass. `REPORT.md` has the numerator and denominator per category and runtime.
