# API-01: createRecordSql without `$dbx`

Decision: adopt. `createRecordSql(app, options?)` is added; `createRecordSql(app, dbx, options?)` keeps working.

## Why `$dbx` was an argument

`createRecordSql` runs every query as `app.recordQuery(collection).andWhere(dbx.exp(sql, params))`. The compiled
condition reaches the native query only as a dbx expression, and the app object (`e.app`, `txApp`) has no method that
builds one. `dbxExp()` and `PreparedDbxExp.bind()` call `dbx.exp` for the same reason. So the 0.3.0 change to
`createDbx`, which dropped an argument it never used, does not apply here: something has to supply `dbx.exp`.

## Options compared

| Option | Result |
| --- | --- |
| A native equivalent of `dbx.exp` on the app or on `recordQuery()` | None: `andWhere` takes a dbx expression, and the expressions come from `$dbx`. Raw SQL or plain objects would change the native Record contract, so they are out. |
| Explicit helper injection (`{ helpers: { dbx } }`) | Works, but it moves the same argument into options and adds a second way to pass it. |
| Look up the `$dbx` global when a query runs | Chosen. `$dbx` is a JSVM global that a bundle loaded with `require()` inside a handler can read through `globalThis`. |

## Contract

- A second argument that is an object with an `exp` function is the dbx. Anything else is the options object, which
  keeps its shape (`{ helpers }`).
- An injected dbx always wins, and the global is not read then.
- Without one, `globalThis.$dbx` is read inside each query run (`fetch`, `fetchFirst`, `fetchOne`), never at module
  load or when the adapter is created. Nothing is cached, so the query runs on whatever `$dbx` the running hook has.
- A missing global, or one without `exp`, throws `PbQueryError("createRecordSql needs $dbx: pass it or run inside a
  PocketBase hook")` before any native query.
- The app is still an explicit argument, and so is the transaction app (`createRecordSql(txApp)`).
  `createContext` and its minimal app type are unchanged, and it still builds no `createRecordSql`.
- `dbxExp(dbx, ...)` and `PreparedDbxExp.bind(dbx, ...)` keep their explicit dbx parameter, because their result is
  handed to the caller's own native query. `prepareDbxExp(scope, condition, prefix)` takes no dbx and is unchanged.
- Untyped JS: `createRecordSql(app, $dbx, options)` keeps its meaning. `createRecordSql(app, options)` cannot be
  mistaken for a dbx, because options have no `exp` function. If `$dbx` is undefined in the three-argument form, the
  call reads as `createRecordSql(app, undefined)`, and a run then falls back to the global.
- The performance harness keeps calling each older source with its own signature; the three-argument form is still
  valid.

## Evidence

- `tests/integration/specs/record-sql-dbx.spec.ts` (PocketBase 0.40.6) runs every case through both
  `createRecordSql(app)` and `createRecordSql(app, $dbx)`. Both forms give the same natively serialized Records, with
  hidden fields left out, and the same hidden-field values through `getString`. A re-save of a loaded Record keeps its
  other fields, and a `txApp` read sees the transaction's uncommitted row. `NoRowsError` and `TooManyRowsError` are the
  same, and so are the logged statements, one SELECT per read.
- `packages/pb-query/tests/record-sql.test.ts` covers these points without a Node global:
  - an injected dbx is used and the global is never read;
  - the global is read once per run, not at creation;
  - a missing global throws before any native query.
