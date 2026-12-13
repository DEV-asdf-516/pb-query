# Changelog

## Unreleased

### Added

- `pb-query/sdk` exports `SdkCreateOf<C>` and `SdkUpdateOf<C>`. `records.create` and `records.update` take them as
  `data`, so file fields accept `File` and `Blob` uploads: `string | Blob` for a single file field and
  `(string | Blob)[]` for a multi file field. The PocketBase JS SDK sends such a body as multipart. `CreateOf` and
  `UpdateOf` take an optional third `Upload` type argument (default `never`, so their meaning is unchanged). Results
  and reads still hold stored file names, and JSVM payloads still exclude file fields. SDK code that uses these types
  needs the DOM lib or `@types/node` for `Blob`.

## 0.3.0

### Breaking

- `createDbx(app, dbx, options?)` is now `createDbx(app, options?)`. The `dbx` argument has not been used since 0.2.0.
  Remove it from every call; injected `helpers` move to the second argument:

  ```js
  // before
  createDbx(app, $dbx);
  createDbx(app, $dbx, { helpers });

  // after
  createDbx(app);
  createDbx(app, { helpers });
  ```

  Old calls with a typed `dbx` fail to compile. Two old calls stay silent, so search your hooks for them:

  - `createDbx(app, $dbx)` runs without an error, in JS without type checking and in TypeScript when `dbx` is typed
    `any` or `object`.
  - `createDbx(app, $dbx, { helpers })` ignores the injected `helpers` and uses the JSVM globals, in JS without type
    checking. In TypeScript three arguments are always a type error.

  `createRecordSql(app, dbx)` and `dbxExp(dbx, ...)` still take `dbx`.

### Added

- `createContext(app, { helpers }?)` in `pb-query/jsvm` returns `{ db, records }`, the `createDbx` and `createRecords`
  adapters of one app, to create once per request and pass to services and repositories. Inside `runInTransaction`
  create another one from `txApp`; a write through the outer one hangs the request there. Nothing is cached or shared
  between calls. The type is `JsvmContext`.

## 0.2.1

### Added

- JSVM `createRecords().create` and `.update` take `{ returning: "plain" | "native" | "none" }`. `"native"` returns the
  saved native Record itself and `"none"` returns nothing; both skip building the plain object. The default stays
  `"plain"` with the same value and type. The save (validation, hooks, SQL, rollback) is the same in every mode.
- Types `JsvmReturning`, `JsvmWriteOptions` and `JsvmSaved` in `pb-query/jsvm`.

### Changed

- JSVM `createRecords` reads that return several records read the collection's field metadata once per query instead of
  once per record: 100 records take 52 to 58 % less time in `tests/perf`. Results are unchanged.

## 0.2.0

### Fixed

- `createDbx` returns nullable scan results (LEFT JOIN columns, nullable json/aggregate/expression columns, raw
  `sql.*` columns, compound results) as `null` or JS primitives instead of native Go values (D1). NULL, `""`, `0` and
  `false` stay distinct.
- JSVM `createRecords().create` resolves the collection with `findCachedCollectionByNameOrId`, removing the
  `_collections` query from every create (R8).
- `createDbx`, `createRecords` and `createRecordSql` take minimal app types (`JsvmDbApp`, `JsvmRecordsApp`,
  `JsvmRecordSqlApp`), and `JsvmApp` declares `runInTransaction` (R7). `JsvmApp` satisfies all three, so it also
  declares `recordQuery`; a hand-written object typed `JsvmApp` needs that member.
- `createDbx` returns output keys that PocketBase's `DynamicModel` renames or rejects (`sF`, `bT`, `oAuth2`, `Foo`, `_x`,
  keys that differ only in case). Such a value was silently `undefined`, or the request failed with HTTP 500.

### Added

- SQL expressions: `add`, `sub`, `mul`, `div`, `neg` and `caseWhen(...).when(...).else(...)`; comparisons take
  expressions and scalar subqueries; `update().set()` takes typed expressions per column (R1, R2, R4).
- `jsonRows(alias, rows, columns)`: a JSON row source in one binding for bulk inserts and per-key updates, and
  `insertInto(T).select(query)` (R1, R2, R3).
- `jsonRows` columns can be declared by table fields (`{ kind: ITEMS.kind }`), which take the field's stored type,
  NULL-ability and `select` values and check them at runtime, so a JSON source fits a `select` column without a cast.
  Integers beyond `Number.MAX_SAFE_INTEGER` are rejected, because SQLite reads another integer from their JSON digits, and
  the checked values are what is serialized, whatever a `toJSON()` of a row or of the array, or a getter, returns later.
- `field.inJson(values)` / `field.notInJson(values)`: SQL-only `in()`/`notIn()` with the list in one JSON binding.
- Derived tables with `select(...).as(name)`, and `crossJoin(T).on(...)` (D2, D3).
- `keyset()` with two or more sorts adds the first sort's outer bound, so SQLite can search an index on it (D4).
- `pb-query/jsvm`: `createRecordSql(app, dbx)` returns native Records from one `app.recordQuery()` with bound
  conditions, sorting and paging (no projection), and `dbxExp(dbx, C, condition, prefix)` compiles a condition into
  a `$dbx.exp` value with `<prefix>_pN` parameters for native queries (D5).
- JSVM `createRecords().update(C, record, data)` saves an already loaded Record without reading it again, after
  checking its collection (R6).
- `createDbx(app, dbx, { helpers })` and `createRecords(app, { helpers: { Record } })` accept the JSVM globals they
  use, resolved when a query runs (D9).
- `nameOf(table | field)` returns the stored name as an exact literal type (R9), and `dateToMs(text)` converts
  PocketBase datetime text to UTC epoch milliseconds (D8).
- SDK adapter: `getOne(id)` with `fields` and `expand`, `fetchPage(page, perPage, { skipTotal })`, and
  `create`/`update` `options.extra` for request-only body fields (D6, D7).
- Back-relation expand: `expand(via(relation))` requests `<collection>_via_<field>`, typed as an array, or as a single
  record when a unique index covers the relation (`f.relation("target", { unique: true })`, emitted by codegen) (D11).
- `pb-query normalize --schema <in> --out <out>` and `normalizeSchema(input)`: a byte-stable collections export
  (sorted by name, collection-level `created`/`updated` removed) (G1).

### Changed

- Performance (PERF1-PERF5, measured on PocketBase 0.40.6, see `tests/perf/RESULTS.md`): builders share their
  methods instead of creating closures per call, `fetchFirst`/`fetchOne` cap the compiled limit, AST patches avoid
  object spread, every select runs as `newQuery(...).bind(...).all()`, field methods are created once per field
  category, and `in()` lists and `insertInto().values()` allocate less per value.
- `createDbx` selects allocate less and take less time per query: builders, AST copies, SQL compilation, scan shapes and row
  conversion create fewer temporary objects. SQL, bindings, rows, types and errors are unchanged. Figures are in
  `tests/perf/RESULTS.md` (`select-final`).
- `insertInto().values()` keeps its cells in one flat list instead of a node per cell. SQL, bindings and errors are
  unchanged. The exported type `SqlWriteNode` keeps its 0.1.0 shape and is deprecated: no API returns or accepts such a
  node, so there is nothing to migrate to.
- **Detached methods.** Methods of fields (`eq`, `asc`, ...), of select and union builders and of their `createDbx`
  counterparts (`where`, `limit`, `fetch`, `compile`, ...) read their object from `this`. In 0.1.0 they were closures, so
  `const { eq } = POSTS.title` or `const { fetch } = query` worked; such a call now throws `TypeError`. Call them on the
  object or wrap them in an arrow function. The methods of `createDbx(...)` itself, write builders and conditions still
  work when detached.

### Documented

- The measured binding limit (32766 bindings run, 32767 fail and write nothing) and that pb-query never splits a
  statement; the measured partial-index plan of bound values (no literal API) (R5); the execution path of each query
  shape (D10); the reproducible export procedure and path-only ignore guidance for the generated file (G1, G2).
