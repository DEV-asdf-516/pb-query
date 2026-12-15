# Changelog

## Unreleased

### Added

- `pb-query/sql` expresses SQLite collation, GLOB, FTS5 MATCH and unary plus natively:
  - `collate(x, "BINARY" | "NOCASE" | "RTRIM")` renders `(x COLLATE NAME)` and keeps the type of `x`. The types
    `Collation`, `CollateNode` and `UnaryPlusNode` are exported.
  - `glob(x, pattern)` and `notGlob(x, pattern)` render `x [NOT ]GLOB pattern`.
  - `match(T, query)` and `match(T.column, query)` run FTS5 `MATCH` on a `table()` declaration (aliases included); a
    table target renders through the hidden column named after the table. The query is bound unchanged.
  - `unaryPlus(x)` renders `(+x)`, which drops the column affinity and keeps SQLite from using an index on `x`.
- Every SQL expression, collated ones included, has `in`/`notIn` (list or single-column subquery) and
  `between`/`notBetween`. Text, number and date fields have SQL-only `between`/`notBetween`. `BETWEEN` renders as
  one native `BETWEEN`; an empty `in`/`notIn` list keeps its existing meaning.
- `pb-query/jsvm` `dbxExp(dbx, [T1, T2, ...], condition, prefix)` compiles a condition over a joined scope, for native
  queries that join another table (for example an FTS5 table) to a Record query.
- `pb-query/jsvm` `prepareDbxExp(scope, condition, prefix)` compiles a condition once and returns a frozen plan;
  `plan.bind(dbx, values)` checks the values and returns `dbx.exp(sql, params)` with a new parameter object, without
  rebuilding or re-rendering the condition. Its SQL and parameters equal those of `dbxExp()` with the values written in.
  The `PreparedDbxExp` type is exported.
- `pb-query/sql` `param.text/int/number/bool/date/oneOf(name)` declare named slots for comparison, `BETWEEN`, `IN`,
  `GLOB` and `MATCH` operands. Their names and value types are inferred into `bind()`; `dbxExp`, `createDbx`,
  `createRecordSql` and the Record API reject a condition with slots, and Record writes in `pb-query/jsvm` and
  `pb-query/sdk` reject a slot anywhere in a field or a `pb-query/sdk` `options.extra` field (nested arrays and plain
  objects included) before anything is set or sent. A slot that does not fit its field, `MATCH` query or `GLOB` pattern
  throws when the condition is built. The `Param` type is exported.
- `or()` with an always-true branch no longer collapses to the empty condition when another branch holds a slot, so the
  slot is kept. `prepareDbxExp()` renders such an `or()` as `dbxExp()` renders the collapsed literal condition, and
  `bind()` still requires and checks the slot. Conditions without slots are unchanged.

### Fixed

- Record API sorts (`RecordQuery`, the SDK and JSVM Record adapters) took any sort, and an expression sort was sent as
  the expression node's name. They now take field sorts only, as `createRecordSql` already did: an expression sort is a
  type error and throws `PbQueryError` at runtime.
- An untyped `` sql<T>`...` `` with a non-string `T` scans as text, so it could not be aliased into a select list, but
  wrapping it in `collate`, `unaryPlus`, `min`, `max`, `fn.coalesce`, `fn.nullif` or `caseWhen` lifted that restriction
  and selected a string typed as `T`. Those wrappers now keep it: `.as()` on them is a type error. Use the typed tags
  (`sql.int`, `sql.real`, `sql.bool`, `sql.text`) to select a raw expression. WHERE, ORDER BY and GROUP BY use is
  unchanged.
- `path()` and `via()` fields (Record API filter names) were accepted as SQL operands and compiled to a column that does
  not exist. SQL expression functions (`collate`, `unaryPlus`, `glob`, `match`, `fn.*`, aggregates, `caseWhen`) reject
  them as a type error, and compiling one in SQL, `match()` and `createRecordSql` `orderBy()` throw `PbQueryError`.

### Changed

- SQL expressions, conditions, `` sql`...` `` and `caseWhen()` keep their methods on a shared prototype instead of
  allocating a closure per method for every object, which cuts what building a query allocates (in the PocketBase JSVM,
  the joined-scope `dbxExp` FTS fixture goes from about 72 KB to about 50 KB per operation). The objects stay frozen and
  a method taken off one (destructured or passed as a callback) still works and reading a method twice gives the same
  function, but the methods are no longer own properties: a spread, `Object.keys()` or `Object.assign()` copy of an
  expression or condition keeps `node` only, so call the methods on the original object.

## 0.4.0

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
