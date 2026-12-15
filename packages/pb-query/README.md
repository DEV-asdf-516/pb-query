# pb-query

Schema-driven, type-safe query DSL for [PocketBase](https://pocketbase.io): Record API queries through the JS SDK
or the server JSVM, and SQLite queries through dbx in server hooks. Values are always bound as parameters, and the
schema you query is generated from your PocketBase collections export.

- Zero runtime dependencies. The runtime entries use no Node built-ins, no DOM APIs and no `$app`/`$dbx` globals;
  adapters take your SDK client, `app` and `$dbx` as arguments.
- ESM with TypeScript declarations. In PocketBase hooks it runs through your own CommonJS bundle.

## Install

```sh
npm install pb-query
```

| Entry | Contents |
| --- | --- |
| `pb-query` | Schema declarations (`collection`, `table`, `alias`, `f`), conditions (`and`, `or`, `not`), `nameOf`, `dateToMs`, shared types and errors |
| `pb-query/filter` | Record filter builder and compiler: `recordQuery`, `path`, `via`, `filter` tag, `compileFilter`, `compileRecordQuery` |
| `pb-query/sql` | SQL builder and compiler: `select`, `selectDistinct`, aggregates, `fn.*`, `add`/`sub`/`mul`/`div`/`neg`, `caseWhen`, subqueries, derived tables, `jsonRows`, `keyset`, `sql` tag |
| `pb-query/sdk` | `createRecords(pb)`: async Record API adapter over your JS SDK client |
| `pb-query/jsvm` | `createRecords(app)`, `createDbx(app)`, `createContext(app)`, `createRecordSql(app, $dbx)`, `dbxExp(...)` and `prepareDbxExp(...)`: synchronous adapters for server hooks |
| `pb-query/codegen` | Node-only `generateSchemaModule` / `checkSchemaModule` / `normalizeSchema` |
| `pb-query` (bin) | CLI: `pb-query generate` / `pb-query check` / `pb-query normalize` |

## Schema generation

Generate a typed module from a collections export inside your project:

```sh
npx pb-query generate --schema ./pb_schema.json --out ./generated/schema.ts
npx pb-query check --schema ./pb_schema.json --out ./generated/schema.ts   # read-only; exits 1 when stale
```

Neither command contacts a server or needs credentials. Output is byte-identical for identical input. Per
collection the module exports a collection object named in UPPER_SNAKE_CASE (`posts` → `POSTS`, `_superusers` →
`SUPERUSERS`) whose properties are the exact field names, plus `<Name>Record`, `<Name>Create`, `<Name>Update`
(not for views) and `<Name>Expand` types.

Unknown field types, malformed entries, relations to missing collections, colliding or reserved export names and
names that are not valid identifiers are reported as `collection.field: message` diagnostics; the command exits 1
and writes nothing. Resolve export name collisions with `--rename ./rename.json` (`{ "collection": "EXPORT_NAME" }`).

Relation fields type as record ids (`string` or `string[]`), file fields as stored file names (never URLs), and
expanded records live in the separate expand type. Record API requiredness and SQLite `NOT NULL` are tracked
separately; the per-field-kind storage mapping was checked against `PRAGMA table_info` on PocketBase 0.40.6. A
relation field is marked `unique` when a single-column `CREATE UNIQUE INDEX` covers it (see back-relation expand).

### Reproducible export

The collections API returns collection-level `created`/`updated` timestamps that change with every server start,
so commit a normalized export:

1. Start a temporary PocketBase from your migrations with an empty data directory, for example
   `pocketbase superuser upsert <email> <password> --dir=<tmp>` and
   `pocketbase serve --dir=<tmp> --migrationsDir=pb_migrations`.
2. Export the collections as that superuser: `GET /api/collections?perPage=500` (or Dashboard → Settings → Export
   collections).
3. `npx pb-query normalize --schema ./export.json --out ./pb_schema.json`.
4. `npx pb-query generate --schema ./pb_schema.json --out ./generated/schema.ts`, and `check` in CI.

`normalize` (and `normalizeSchema(input)` from `pb-query/codegen`) accepts the collections array or the list
response (`{ items: [...] }`). It drops only each collection's top-level `created` and `updated`, sorts the
collections by name and keeps everything else unchanged (keys, field order, index order, rules, options), written as
2-space JSON with a trailing newline. Two exports of the same schema with different timestamps or collection order
give byte-identical files, and so byte-identical generated modules. Input that is not an array of named collections
exits 1 with a diagnostic and writes nothing. `generate` and `check` are unchanged, and `check` stays read-only.

### The generated file in your checks

The generated module is machine output: it uses double quotes, a header comment and option objects such as
`{ required: true }` that a project's own style rules may not allow. Exclude it by its path only and keep every other
file under your full rule set:

- Prettier: add the path to `.prettierignore` (`generated/schema.ts`).
- ESLint, the regular config and any fast-check config: an `ignores: ["generated/schema.ts"]` entry. Do not disable
  security or query rules for a directory or for all `.ts` files to make room for it.
- Comment or header checks: skip the same path.

`pb-query check` guards the file's content instead. There is no output-format option.

### Manual declarations

For tables outside the export, declare them by hand with the same field constructors:

```ts
import { collection, f, table } from "pb-query";

export const NOTES = collection("notes", "base", { id: f.text({ required: true }), body: f.text(), tags: f.select(["a", "b"], { multi: true }) });
export const EVENTS = table("legacy_events", { id: f.text({ required: true }), kind: f.text() }); // SQL-only table or view
```

SQL-only tables work in `pb-query/sql` and `createDbx`; passing them to a Record API method is a type error.

### Names

`nameOf(POSTS)` returns the stored collection name (never an alias) and `nameOf(POSTS.title)` the stored column
name, each typed as its exact literal (`"posts"`, `"title"`). Use it where native code needs a name, for example
`record.set(nameOf(POSTS.title), value)`, instead of reading the field's `node`. Relation `path()` and `via()` fields
are type errors there because they name a path, not a column.

## Conditions

```ts
import { and, or, not } from "pb-query";
import { POSTS } from "./generated/schema.js";

const visible = and(POSTS.published.eq(true), keyword ? POSTS.title.contains(keyword) : undefined);
```

- Conditions are immutable values: reusing one in several queries never changes it.
- `and()`/`or()` drop `undefined` operands; when nothing remains the result is the empty condition, which means
  "no filter" for reads. Comparing with `undefined` or `null` throws; use `isNull`/`isNotNull` (SQL) and
  `isEmpty`/`isNotEmpty` (Record API). `in([])` matches no rows; `notIn([])` is the empty condition.
- Operators per field kind: `eq`, `ne`, `in`, `notIn` on every scalar kind; `lt`, `lte`, `gt`, `gte` on number,
  text-like, date and autodate; `contains`, `startsWith`, `endsWith` on text-like kinds; `bool` has `eq`/`ne` only.
  Multi-value fields (multi select, relation, file) use `.any()` / `.all()` element operators. `json` fields have
  no typed operators; use the raw escape hatch. Using an operator a kind does not support is a type error.
- Field methods are called on their field (`POSTS.title.eq(x)`); a method detached from its field is not supported. The
  same holds for select and union builders (`query.where(...)`, `query.fetch()`): a detached call throws `TypeError`.
  The methods of `createDbx(...)` itself can be destructured (`const { select, insertInto } = createDbx(app)`).

## Record API: JS SDK

```ts
import PocketBase from "pocketbase";
import { createRecords } from "pb-query/sdk";
import { via } from "pb-query/filter";
import { COMMENTS, MEMBERS, POSTS } from "./generated/schema.js";

const records = createRecords(new PocketBase("http://127.0.0.1:8090"));

const page = await records
  .select(POSTS.id, POSTS.title)
  .from(POSTS)
  .where(POSTS.published.eq(true))
  .expand(POSTS.author, { select: [MEMBERS.nickname] })
  .orderBy(POSTS.created.desc())
  .fetchPage(1, 20, { skipTotal: true }); // { page, perPage, totalItems, totalPages, items }

const post = await records.select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author).getOne(id);
const commented = await records.from(POSTS).where(via(COMMENTS.post, COMMENTS.message).any().contains("review")).fetchAll();
```

- `select` maps to `fields`, `expand` takes relation fields or `path(relation, ...)` paths, filters compile to
  `{:pN}` placeholders passed through `pb.filter(expression, params)`.
- `fetchPage(page, perPage, { skipTotal })` returns the SDK list result unchanged; `skipTotal` is passed only when
  given, and with `true` the SDK reports `totalItems`/`totalPages` as `-1`. `fetchAll()` returns every match,
  `fetchFirst()` the first match or `null`, `fetchOne()` exactly one or throws `NoRowsError` / `TooManyRowsError`.
  `getOne(id)` reads one record by id with `fields` and `expand` only: it rejects `where()`/`orderBy()` with
  `PbQueryError`, and a missing id rejects with the SDK's 404 error. SDK errors propagate unchanged.
- Expanded relations are optional in the result type because API rules can omit them.
- Writes: `records.create(POSTS, data, options?)`, `records.update(POSTS, id, data, options?)` and
  `records.delete(POSTS, id)` call the SDK's `create`/`update`/`delete`, so validation, hooks and API rules apply.
  `options.extra` sends request-only body fields that your hooks read (for example `{ extra: { baseRevision } }`);
  a key that is a field of the collection or `id` is a type error and a runtime `PbQueryError` (pass it in `data`).
- File uploads: `create` takes `SdkCreateOf<C>` and `update` takes `SdkUpdateOf<C>`, both from `pb-query/sdk`. In
  these types a single file field takes `string | Blob` and a multi file field takes `(string | Blob)[]`. `File` is a
  `Blob`, so both work. A string is the name of a file the record already stores; a `File` or `Blob` uploads a new
  file. pb-query passes the values to the SDK as they are, and the PocketBase JS SDK sends a body that contains a
  `File` or `Blob` as multipart. Results (`ReadOf<C>`) and reads hold the stored file names: `string` for a single
  field and `string[]` for a multi field. `CreateOf<C>` and `UpdateOf<C>` keep string file names only.

  ```ts
  import { createRecords, type SdkCreateOf, type SdkUpdateOf } from "pb-query/sdk";

  // cover is a single file field, attachments a multi file field.
  const data: SdkCreateOf<typeof POSTS> = { title: "Release", cover: coverFile, attachments: [pdfFile, new Blob([bytes])] };
  const post = await records.create(POSTS, data); // post.cover: string, post.attachments: string[]

  await records.update(POSTS, post.id, { cover: new Blob([bytes], { type: "image/png" }) });
  const keepFirst: SdkUpdateOf<typeof POSTS> = { attachments: [post.attachments[0]!, extraFile] };
  await records.update(POSTS, post.id, keepFirst);
  ```

  Server behaviour, checked against the native SDK with the same payload on PocketBase 0.40.6 and JS SDK 0.29.0:

  - New uploads replace the field's files; the replaced files are no longer served.
  - An update with names only keeps exactly the listed names, in the listed order, and removes the rest.
  - A mixed array keeps the listed existing names and stores them before the new uploads, wherever they appear in
    the payload. Unlisted existing files are removed.
  - `""` clears a single file field and `[]` clears a multi file field. An update without the field keeps its files.
  - A stored name is the original name with `_` and ten random characters before the extension. A `Blob` without a
    name is stored as `blob_…` with the extension of its detected type.
  - Validation errors such as a missing required file or more files than the field allows reject with the same
    `ClientResponseError` as the native SDK.

  Other combinations and versions are not verified. The modifier keys `field+`, `+field` and `field-` are not typed.
  `Blob` and `File` are global types: compile SDK code with the DOM lib or `@types/node`, as the `pocketbase`
  package's own declarations require. JSVM and SQL code need neither.

### Back-relation expand

`via(relation)` with one argument is a back-relation handle that `expand()` accepts: `expand(via(COMMENTS.post))`
requests `comments_via_post` and types it as an array of comments, or as a single optional record when a unique
index covers the relation field. It works in the SDK and the JSVM Record adapters. With two arguments `via()` stays
the filter path shown above.

## Record API and SQL in server hooks (JSVM)

Bundle hook code to CommonJS and call it from a handler with the handler's app. Verified build paths: esbuild
(`format: "cjs"`, `target: "es2015"`, `platform: "neutral"`, `bundle: true`) and Vite library mode (`formats:
["cjs"]`, `target: "es2017"`).

```ts
// src/posts.ts, bundled to pb_hooks/lib/posts.js
import { createDbx, createRecords, type JsvmApp } from "pb-query/jsvm";
import { MEMBERS, POSTS } from "./generated/schema.js";

export function report(app: JsvmApp) {
  const latest = createRecords(app).select(POSTS.title).from(POSTS).orderBy(POSTS.created.desc()).fetchFirst();
  const rows = createDbx(app)
    .select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title) // title: string | null (LEFT JOIN)
    .from(MEMBERS)
    .leftJoin(POSTS)
    .on(POSTS.author.eq(MEMBERS.id))
    .where(MEMBERS.level.gte(18))
    .orderBy(MEMBERS.nickname.asc())
    .limit(20)
    .fetch();
  return { latest, rows };
}
```

```js
// pb_hooks/report.pb.js
routerAdd("GET", "/api/report", (e) => {
  const lib = require(`${__hooks}/lib/posts.js`);
  return e.json(200, lib.report(e.app));
});
```

- App types are minimal per adapter: `createDbx` needs a `JsvmDbApp` (`db()` only), `createRecords` a
  `JsvmRecordsApp`, `createRecordSql` a `JsvmRecordSqlApp` (`recordQuery()` only). `JsvmApp` extends them and adds
  `findCollectionByNameOrId` and `runInTransaction(fn: (txApp: JsvmApp) => void)`, so transaction callbacks need no
  cast. Your own app type works wherever it has these members.
- Transactions: the library never opens one and never reads the global `$app`. Inside
  `app.runInTransaction((txApp) => { ... })` create the adapters from `txApp`.
- JSVM helpers: `createDbx(app, { helpers })` and `createRecords(app, { helpers: { Record } })` accept the JSVM
  globals they use (`DynamicModel`, `arrayOf`, `nullString`, `nullInt`, `nullFloat`, `nullBool`, `Record`). An
  injected helper wins; otherwise the global is looked up when a query runs, and a missing one throws
  `PbQueryError`. Node unit tests can run the adapters on a fake app with injected helpers and no global stubs.

### One context per request

`createContext(app)` returns both adapters of an app, so services and repositories take one argument:

```ts
import { createContext, type JsvmApp, type JsvmContext } from "pb-query/jsvm";

const teamTitles = (ctx: JsvmContext) => ctx.db.select(TEAMS.title).from(TEAMS).limit(20).fetch();

export function addTeam(app: JsvmApp, title: string) {
  app.runInTransaction((txApp) => {
    const tx = createContext(txApp);
    tx.records.create(TEAMS, { title });
    tx.db.deleteFrom(TEAMS).where(TEAMS.title.eq("draft")).execute();
  });
  return teamTitles(createContext(app));
}
```

- Create it in the handler from `e.app` and pass it on. Do not keep one at module level: it belongs to that app.
- Inside `runInTransaction` create a new one from `txApp` and pass that. Never write through a context of the outer app
  there: the write waits for the transaction that is waiting for it, and the request hangs (measured on PocketBase 0.40.6).
- `{ helpers }` takes the helpers of both adapters. `createRecordSql` is not included, because it needs `$dbx`.

### Record API adapter (plain objects)

- JSVM `createRecords(app)` has the same builder and fetch methods as the SDK adapter, synchronously, and returns
  plain objects. It runs with the server's direct access and does not apply API rules.
- `create(C, data)` finds the collection with `app.findCachedCollectionByNameOrId`; measured on PocketBase 0.40.6 it
  logs only the INSERT, with no `_collections` SELECT. That is PocketBase's own collection cache: a collection changed
  earlier in the same request, before PocketBase refreshes the cache, is not supported.
- `update(C, id, data)` reads the record with `findRecordById` and saves it. `update(C, record, data)` saves a Record
  you already hold (`e.record`, `e.auth`, a `createRecordSql` result) without reading it again. It throws
  `PbQueryError` before `set`/`save` when the record's collection is not `C`, then runs `app.save` with validation and
  hooks on the app you passed (`txApp` inside a transaction). File fields stay excluded from writes:
  `JsvmCreateOf<C>` and `JsvmUpdateOf<C>` have no file keys, and file uploads and the modifier keys `field+`,
  `+field` and `field-` are not supported in JSVM.
- `create` and `update` take an optional last argument `{ returning }` that chooses the result. The save itself is the
  same in every mode: same `set` calls, one `app.save`, same validation, hooks, SQL and rollback.

| `returning` | result | use it when |
| --- | --- | --- |
| `"plain"` (default) | plain object, `ReadOf<C>`: JSON parsed, multi values as arrays, no hidden fields | you read the saved values or send them as JSON |
| `"native"` | the saved native Record itself, `JsvmWritableRecord` | you pass the Record on to PocketBase (another save, `e.json`) |
| `"none"` | `undefined` | you ignore the result |

```ts
const records = createRecords(app);

const post = records.create(POSTS, { title: "a" }); // plain, as before
records.update(POSTS, post.id, { score: 2 }, { returning: "none" });
const native = records.update(POSTS, post.id, { score: 3 }, { returning: "native" });
records.update(POSTS, native, { published: true }, { returning: "none" }); // no re-read
```

- Building the plain object reads every field of the saved record through the JSVM, so its cost grows with the number of
  fields. `"native"` and `"none"` skip it: measured 21 to 34 % less time per write with 5 fields and 31 to 47 % less with
  21 fields ([tests/perf/RESULTS.md](../../tests/perf/RESULTS.md)). Existing calls need no change: switch a write to
  `"none"` when its result is unused, to `"native"` when native code uses the Record next, and keep the default where the
  plain object is read.
- A native Record has PocketBase's own API and serialization, not those of the plain object: `get*()` reads hidden fields
  too, and what `e.json` shows follows PocketBase's rules. Do not use it to hide fields.
- The result type follows a literal mode. A mode known only at runtime gives the union of the possible results. An
  unknown mode or option is a type error and throws `PbQueryError` before anything is read, set or saved.

### Native Records: createRecordSql and dbxExp

```ts
import { nameOf } from "pb-query";
import { createRecordSql, dbxExp } from "pb-query/jsvm";

const posts = createRecordSql(app, dbx).from(POSTS).where(POSTS.score.gt(1)).orderBy(POSTS.score.desc()).limit(10).fetch();
// native Records: e.json(200, posts) serializes them as PocketBase does; createRecords(app).update(POSTS, posts[0], data) saves one.

const rows = arrayOf(new Record());
app
  .recordQuery(nameOf(POSTS))
  .andWhere(dbxExp(dbx, POSTS, POSTS.published.eq(true), "a"))
  .andWhere(dbxExp(dbx, POSTS, POSTS.title.startsWith(prefix), "b"))
  .orderBy("created DESC")
  .limit(20)
  .all(rows);
```

- `createRecordSql(app, dbx).from(C)` takes a Record API collection (SQL-only tables are type errors), `where()`
  with SQL conditions on `C` (subqueries allowed), `orderBy()` with field sorts of `C`, `limit`/`offset`, and
  `fetch`/`fetchFirst`/`fetchOne` with the usual cardinality. It runs one `app.recordQuery(<name>)` with one
  `andWhere($dbx.exp(sql, params))` and returns native Records, with no plain conversion and no re-read. Measured on
  PocketBase 0.40.6 its response is byte-identical to the hand-written `recordQuery`.
- It always reads full rows; there is no projection. A Record loaded from a column subset serializes every
  unselected field as a zero value, and `app.save()` on it overwrites those columns with zero values (measured on
  0.40.6). Read a projection as plain objects through `createDbx` instead.
- `dbxExp(dbx, C, condition, prefix)` compiles a SQL condition on `C` into a `$dbx.exp` value for native queries
  that choose their own projection and sorting (`app.recordQuery(...)`, `app.db().select(...)`). Values are bound,
  and parameters are named `<prefix>_p<N>`; `prefix` must be an identifier (checked by type and at runtime). Give
  every expression in one native query its own prefix: measured on PocketBase 0.40.6, two `$dbx.exp` values that
  reuse a parameter name in one query are silently bound to the last value. Columns render as `[[<table>.<column>]]`
  with the stored name, so the native query must expose `C` under that name (or under the alias the condition was
  written for).
- `dbxExp(dbx, [C, T, ...], condition, prefix)` takes a joined scope: the condition may reference every listed table
  (Record collections or `table()` declarations, aliases included), and the native query must join them under their
  stored names or aliases. For example an FTS5 search over native Records:

  ```ts
  app
    .recordQuery(nameOf(POSTS))
    .innerJoin(nameOf(POSTS_FTS), dbxExp(dbx, [POSTS, POSTS_FTS], POSTS_FTS.postId.eq(POSTS.id), "j"))
    .andWhere(dbxExp(dbx, [POSTS, POSTS_FTS], match(POSTS_FTS, term), "m"))
    .orderBy("posts.id ASC")
    .all(rows);
  ```

- Record API sorts take fields only: `orderBy()` of `createRecordSql`, the SDK and JSVM Record adapters and
  `RecordQuery` accepts field sorts, an expression sort (`collate`, `unaryPlus`, `fn.*`, `caseWhen`, ...) is a type
  error, and one passed past the types throws `PbQueryError`. Sort by an expression through `createDbx` selects.

Access modes: `createRecordSql` results and Record-backed saves (`update(C, record, data)`) work on native Records;
`createDbx` SQL selects and `createRecords` reads return plain objects, as before. When a read needs the native Record,
use `createRecordSql`: it skips the plain conversion.

#### Compile once, bind per request: prepareDbxExp and param

`dbxExp()` builds and compiles its condition on every call. When a native query runs the same condition with only some
values changing (a search term, a kind), prepare the condition once with named slots and bind the values per request:

```ts
import { and, nameOf } from "pb-query";
import { match, param, unaryPlus } from "pb-query/sql";
import { prepareDbxExp } from "pb-query/jsvm";

// Module level: compiled once per JSVM runtime, without a DB connection.
const JOIN = prepareDbxExp([ENTRIES, ENTRIES_FTS], ENTRIES_FTS.ref.eq(ENTRIES.id), "j");
const SEARCH = prepareDbxExp(
  [ENTRIES, ENTRIES_FTS],
  and(match(ENTRIES_FTS, param.text("query")), unaryPlus(ENTRIES.kind).eq(param.oneOf("kind", ["a", "b", "c"]))),
  "m",
);

// Per request, also inside a transaction: bind with the dbx of that call.
$app.runInTransaction((txApp) => {
  const rows = arrayOf(new Record());
  txApp
    .recordQuery(nameOf(ENTRIES))
    .innerJoin(nameOf(ENTRIES_FTS), JOIN.bind($dbx, {}))
    .andWhere(SEARCH.bind($dbx, { query: term, kind }))
    .all(rows);
});
```

That is the two-plan form: the fixed join and one WHERE plan. The three-plan form keeps the three `dbxExp()` calls of an
existing query and prepares each of them (`JOIN`, a `match(ENTRIES_FTS, param.text("query"))` plan with prefix `m` and a
`unaryPlus(ENTRIES.kind).eq(param.oneOf(...))` plan with prefix `k`), binding each per request. Both render the same SQL
as the `dbxExp()` calls with the values written in.

- Choose `prepareDbxExp` when the condition's shape is fixed and runs often; keep `dbxExp` when the shape itself depends
  on the request (optional filters, lists of varying length) or the condition runs once. Prepare at module level, not
  inside a request: in the FTS Record measurement a module-level plan paid for itself after 3 operations in one JSVM
  runtime, and preparing in every request was slower than `dbxExp` ([tests/perf/README.md](../../tests/perf/README.md)).
  Hand-written `$dbx.exp(...)` stays available.
- Scope and prefix work as in `dbxExp`: a collection or a non-empty tuple of declared tables, a condition on them, and an
  identifier prefix, with the same errors. Parameters are still named `<prefix>_p<N>`; slot names are separate from them
  and never reach the SQL text.
- That the condition uses only the scope's tables (by alias) is a TypeScript check. At runtime both functions check the
  scope's shape and the prefix only, so a JavaScript caller that passes a condition on another table gets SQL naming that
  table.
- Each plan knows its own prefix only. Plans whose expressions go into one native query need distinct prefixes, as in the
  example (`j`, `m`, `k`); nothing can detect a clash between two independently prepared plans.
- `param.text`, `param.int` (safe integer), `param.number` (finite), `param.bool`, `param.date` (string or valid
  `Date`, converted like a plain date value) and `param.oneOf(name, values)` (one of the listed strings or numbers). The
  names and value types flow into `bind`: a missing, extra or wrongly typed binding is a type error, as is one name used
  with two kinds. A plan without slots binds `{}`.
- `bind(dbx, values)` checks again at runtime: a missing slot, `undefined`, `null`, a wrong type, a value outside
  `oneOf` and any own key that is not a slot throw `PbQueryError`. Every own key, symbols and non-enumerable keys
  included, is checked before any value is read; then each slot is read once, from an own key. It builds a new parameter
  object and returns `dbx.exp(sql, params)` on the dbx it is given; it does not touch the condition again.
- A slot must fit where it goes, as its type says. Against a select field, also under `unaryPlus` or `collate`, only a
  `param.oneOf()` over that field's values fits; text, number, bool and date fields take slots of their kind; `match()`
  and `glob()` take `param.text()` or a `param.oneOf()` of strings. A slot that does not fit throws `PbQueryError` when the
  condition is built, also for JavaScript callers.
- Slots go where a value is compared: field and expression `eq`/`ne`/`lt`/`lte`/`gt`/`gte` (the left side may be
  `unaryPlus` or `collate`), `between`/`notBetween` bounds, `glob`/`notGlob` patterns, `match` queries (table and
  column) and fixed-length `in`/`notIn` lists, under `and`/`or`/`not`, inside subqueries, `caseWhen` conditions and
  `` sql`...` `` conditions, mixed with plain values. Anywhere else (function arguments, arithmetic, `caseWhen` values,
  `contains`, `` sql`...` `` values, writes) a slot throws `PbQueryError`, and `dbxExp`, `createDbx`, `createRecordSql`
  and the Record API reject a condition with slots. Record writes (`create` and `update` of `createRecords` in
  `pb-query/jsvm` and `pb-query/sdk`) check every field, and every `options.extra` field of `pb-query/sdk`, before
  anything is set or sent and reject a slot anywhere in them: the slot itself, a condition holding one, or one inside
  nested arrays and plain objects. Data that only has the same shape is written as before.
- An always-true branch (an empty condition or a `notIn([])`) folds as in the literal condition: the `or()` around it
  renders as `1 = 1`, drops out of an enclosing `and()` and stays `NOT (1 = 1)` under `not()`, so `plan.sql` and the bound
  parameters equal those of `dbxExp()` with the values written in. `bind()` still requires and checks the slots of the
  dropped branches; they take no placeholder.
- A plan is frozen and holds only its SQL text, the fixed values and the slot rules: no app, `txApp`, dbx or earlier
  values, so one plan serves every request and transaction. It is not an SQLite prepared statement; PocketBase still
  runs the SQL.

##### Example: a song search whose shape varies

A song search joins an FTS5 title table (`songs_title_fts(title, songId UNINDEXED, tokenize = 'trigram')`), matches the
title as a phrase and filters a `category` select (`"original"`, `"cover"`) with a unary plus, so SQLite uses the title
match instead of the category index. The category, the publish scope and a keyset cursor are optional. Prepare one plan per
fixed shape, keep `dbxExp` for the optional parts, and give every expression of the query its own prefix:

```ts
const SONGS_TITLE_FTS = table("songs_title_fts", { songId: f.text({ required: true }) });
const TITLE_SCOPE = [SONGS, SONGS_TITLE_FTS] as const;
const SONG_ORDER = [SONGS.releasedOn.desc(), SONGS.id.desc()] as const;

// Module level: one plan per shape.
const TITLE_JOIN = prepareDbxExp(TITLE_SCOPE, SONGS_TITLE_FTS.songId.eq(SONGS.id), "j");
const TITLE = prepareDbxExp(TITLE_SCOPE, match(SONGS_TITLE_FTS, param.text("phrase")), "t");
const TITLE_IN_CATEGORY = prepareDbxExp(
  TITLE_SCOPE,
  and(match(SONGS_TITLE_FTS, param.text("phrase")), unaryPlus(SONGS.category).eq(param.oneOf("category", ["original", "cover"]))),
  "t",
);

// Per request: the term as one FTS5 phrase, as the hand-written search quoted it.
const phrase = `"${term.replace(/"/g, '""')}"`;
let query = $app
  .recordQuery(nameOf(SONGS))
  .innerJoin(nameOf(SONGS_TITLE_FTS), TITLE_JOIN.bind($dbx, {}))
  .andWhere(category === null ? TITLE.bind($dbx, { phrase }) : TITLE_IN_CATEGORY.bind($dbx, { phrase, category }));
if (publishedOnly) query = query.andWhere(dbxExp($dbx, SONGS, SONGS.isPublished.eq(true), "p"));
if (cursor !== null) query = query.andWhere(dbxExp($dbx, SONGS, keyset(SONG_ORDER, cursor), "c"));
const rows = arrayOf(new Record());
query.orderBy("[[songs.releasedOn]] DESC", "[[songs.id]] DESC").limit(101).all(rows);
```

This is a native Record query. A search that reads plain columns through a `createDbx` select keeps the DSL `match()` in
its `where()`: plans produce `dbx.exp()` expressions for native queries only, and `createDbx` takes DSL conditions.

### SQL through createDbx

- `fetch()` returns all rows, `fetchFirst()` the first or `null` (the query is capped at `LIMIT 1`), `fetchOne()`
  exactly one or throws (it reads at most 2 rows).
- Nullable results are JS values: LEFT JOIN columns, nullable json, aggregate and expression columns and raw `sql.*`
  columns come back as `null` or a JS primitive, never as a native Go value. NULL, `""`, `0` and `false` stay
  distinct.
- Dates: `date` and `autodate` columns are read as PocketBase datetime text. `dateToMs(text)` converts that text to
  UTC epoch milliseconds (`null` and `""` give `null`; any other text that is not a PocketBase datetime throws
  `PbQueryError`).

Execution path of each query shape (`createDbx`), chosen from the measurements in
[tests/perf/RESULTS.md](../../tests/perf/RESULTS.md):

| query shape | path |
| --- | --- |
| plain select (fields, expressions, aggregates, joins, GROUP BY/HAVING, ORDER BY, LIMIT/OFFSET, DISTINCT) | `app.db().newQuery(compiled select).bind(params).all(rows)` |
| `sql` fragment in a select item | `newQuery` (same) |
| `sql` fragment only in WHERE, ON or HAVING | `newQuery` (same); the native builder with `$dbx.exp` was measured and not adopted |
| scalar, EXISTS or IN subquery; derived table; CROSS JOIN | `newQuery` (same) |
| UNION / UNION ALL compound | `newQuery` with the compound text |
| `fetchFirst` / `fetchOne` | `newQuery`; the compiled limit is capped (1, or 2 to detect a second row) before rendering |
| insert / update / delete | `newQuery(text).bind(params).execute()` |
| `createRecordSql` | `app.recordQuery(name).andWhere($dbx.exp(sql, params))` with orderBy/limit/offset |

Every path renders the same quoted identifiers and bound parameters and keeps the same scope checks.

## SQL

```ts
import { avg, count, exists, keyset, select } from "pb-query/sql";

const q = select(MEMBERS.nickname, count(POSTS.id).as("posts"), avg(POSTS.score).as("mean"))
  .from(MEMBERS)
  .leftJoin(POSTS)
  .on(POSTS.author.eq(MEMBERS.id))
  .groupBy(MEMBERS.nickname)
  .having(count(POSTS.id).gte(2));

q.compile(); // { sql, params } with {{table}} / [[alias.column]] quoting and {:p0}, {:p1}, ... bindings
```

Supported: `select`/`selectDistinct`, `innerJoin`/`leftJoin`/`crossJoin` with `on`, `alias(table, name)`, `where`,
`groupBy`, `having`, `orderBy`, `limit`, `offset`, `union`/`unionAll`, `exists`/`notExists`, `field.in(subquery)`,
`scalar(subquery)`, derived tables, `count`/`countDistinct`/`sum`/`min`/`max`/`avg`, `fn.lower`, `upper`, `trim`,
`length`, `substr`, `replace`, `abs`, `round`, `coalesce`, `nullif`, `date`, `datetime`, `strftime`, arithmetic
`add`/`sub`/`mul`/`div`/`neg`, `caseWhen(...).when(...).else(...)`, `keyset(sorts, cursor)` for keyset paging,
`collate(x, collation)`, `in`/`notIn`/`between`/`notBetween` on every expression, `between`/`notBetween` on text,
number and date fields, `glob`/`notGlob`, FTS5 `match` and `unaryPlus` (see
[SQLite syntax: collation, GLOB, FTS5 MATCH and unary plus](#sqlite-syntax-collation-glob-fts5-match-and-unary-plus)).

Result types: fields keyed by name or `.as(alias)` (duplicate keys are a type error until aliased), LEFT JOIN
columns `T | null`, `count` is `number`, `sum`/`min`/`max` are `T | null`, `avg` is `number | null`. Referencing a
table that is not in FROM/JOIN is a type error. Parameter names are allocated per `compile()` call, shared across
subqueries, and compiling the same query twice gives identical output.

- Expressions: comparisons take a value, a field or an expression of the same type, including a scalar subquery
  (`T.rank.lte(scalar(select(S.rank).from(S).where(S.id.eq(id))))`). Arithmetic and `caseWhen` expressions render
  parenthesised with bound values. All `caseWhen` branches must read as the same scan type; without `.else()` the
  result is nullable.
- Long lists: `field.inJson(values)` and `field.notInJson(values)` are `in()`/`notIn()` with the list in one bound JSON
  array (`IN (SELECT value FROM json_each({:p0}))`), so the SQL text does not grow with the list and the binding limit
  does not apply. An empty list behaves as in `in()`/`notIn()`. A value that is not of the column's type, a non-finite
  number and an integer beyond `Number.MAX_SAFE_INTEGER` throw `PbQueryError`: `json_each` would silently match nothing
  where the bound value matches. SQL only; Record API filters keep `in()`/`notIn()`.
- Derived tables: `select(...).as("name")` (or a compound's `.as`) is a table for `from`, `innerJoin`, `leftJoin` and
  `crossJoin`, with fields named after its select items. For example
  `select(count().as("n")).from(select(I2.id).from(I2).where(...).limit(5).as("ahead"))` keeps the LIMIT inside the
  COUNT. Derived tables are not writable and are not Record API collections.
- `crossJoin(T).on(condition)` renders `CROSS JOIN ... ON`, which keeps SQLite's join order.
- `keyset([A.score.desc(), A.id.asc()], { score, id })` returns the rows after the cursor. With two or more sorts it
  adds the first sort's bound (`score <= :score AND (score < :score OR (score = :score AND id > :id))`). Measured on
  PocketBase 0.40.6 this plans an index SEARCH on the first sort column where the OR alone does not.
- Partial indexes: values stay bound. Measured on PocketBase 0.40.6 (SQLite 3.53.4), with a partial index
  `WHERE flag = 1` the literal `flag = 1` and the bound `flag = {:p0}` (`1` or `true`) both plan that partial index,
  without statistics and after `ANALYZE`. There is no literal API, and you need not inline literals for partial
  indexes on this version.

### SQLite syntax: collation, GLOB, FTS5 MATCH and unary plus

```ts
import { table, f } from "pb-query";
import { collate, glob, match, notGlob, select, unaryPlus } from "pb-query/sql";

const POSTS_FTS = table("posts_fts", { title: f.text(), postId: f.text() });

select(MEMBERS.id).from(MEMBERS).where(collate(MEMBERS.nickname, "NOCASE").in(["ann", "bob"]));
select(MEMBERS.id).from(MEMBERS).where(collate(MEMBERS.nickname, "NOCASE").between("a", "m"));
select(POSTS.id).from(POSTS).where(POSTS.score.between(1, 10));
select(MEMBERS.id).from(MEMBERS).where(glob(MEMBERS.nickname, "[a-z]*").and(notGlob(MEMBERS.nickname, "*_bot")));
select(POSTS.id).from(POSTS).innerJoin(POSTS_FTS).on(POSTS_FTS.postId.eq(POSTS.id)).where(match(POSTS_FTS, term));
select(POSTS.id).from(POSTS).where(unaryPlus(POSTS.score).gt(1)).orderBy(collate(POSTS.title, "NOCASE").asc());
```

- `collate(x, collation)` renders `(x COLLATE NAME)` and keeps the type, nullability and tables of `x`. Only the
  built-in collations `BINARY`, `NOCASE` and `RTRIM` are accepted (checked by type and at runtime). `NOCASE` folds
  ASCII letters only: `"É"` and `"é"` still differ. A collated expression is an expression like any other: compare it,
  sort by it, group by it or select it.
- Every SQL expression (fields, `collate`, `fn.*`, arithmetic, `sql` fragments, ...) has `in`/`notIn` with a list or a
  single-column subquery and `between`/`notBetween`. The collation applies to the left side. An empty list behaves as
  for fields (`in([])` matches no rows, `notIn([])` is the empty condition), and each list value is bound.
  `between(low, high)` renders one native `BETWEEN`; both bounds must have the expression's type and reference only tables in scope. Text, number and date
  fields also have `between`/`notBetween`; these are SQL-only (Record API filters do not offer them).
- `glob(x, pattern)`/`notGlob(x, pattern)` render `x [NOT ]GLOB pattern`, case-sensitive, with a bound or expression
  pattern and no `ESCAPE`.
- `match(T, query)` and `match(T.column, query)` run FTS5 `MATCH`. Declare the FTS5 virtual table with `table()` (it is
  not a PocketBase collection). A table target renders through FTS5's hidden column named after the table,
  `[[alias.table]] MATCH {:p0}`, so it works under an alias or in a self join; a column target renders
  `[[alias.column]] MATCH {:p0}`. The query is bound unchanged. pb-query does not check that the table is an FTS5 table
  or that the query is valid FTS5 syntax: SQLite raises the error when it runs, as it does for `MATCH` under `NOT` or
  inside an `OR` that FTS5 cannot use. Keep `match` as a top-level `AND` term.
- `unaryPlus(x)` renders `(+x)`. It keeps the value but drops the column affinity, so a comparison with it may convert
  values differently than with the bare column, and SQLite will not use an index on `x` for that term. Use it to steer
  the planner away from an index; it does not guarantee that SQLite picks the index you want instead, so check the plan
  (`EXPLAIN QUERY PLAN`) on your data.
- These are SQL-only. Record API filters reject the new conditions, and Record API sorts take fields only, both in the
  types and at runtime (`PbQueryError`).

### SQL writes (server only)

```ts
const db = createDbx(app);
db.insertInto(TEAMS).values([{ title: "a" }, { title: "b" }]).execute();
db.update(TEAMS).set({ title: "x", rank: add(TEAMS.rank, 1) }).where(TEAMS.id.eq(id)).execute();
db.deleteFrom(TEAMS).where(TEAMS.title.startsWith("tmp-")).execute();
```

**SQL writes bypass Record validation, hooks and API rules.** Use `createRecords(...).create/update/delete` when
those must run. An `update`/`delete` without a condition, or with an empty condition, throws `UnsafeWriteError`
before executing unless `.allRows()` is called; writes to auth collections and PocketBase system tables (names
starting with `_`) throw unless `.allowProtectedTable()` is called. `pb-query/sdk` has no SQL execution at all;
authorization and policy decisions stay in your application.

- `update().set()` takes, per column, a stored value or an expression of the column's type over the updated table
  (`neg(T.sort)`, `caseWhen(...)`, `fn.coalesce(scalar(...), T.col)`); value type, NOT NULL and scope are checked.
- `insertInto(T).select(query)` writes the query's output keys as the column list, checked by type and at runtime
  (an unknown key throws `PbQueryError`).
- `jsonRows(alias, rows, columns)` is a FROM-only row source carried in one bound JSON parameter and read through
  `json_each`/`json_extract`; column kinds are `text`, `number`, `bool` and their nullable `?` forms. A column can also
  be declared by a table field (`{ id: "text", kind: T.kind }`): it takes the field's stored type and NULL-ability, and a
  single `select` field accepts only its declared values, in the types and at runtime. A `"text"` column is a plain
  `string`, so inserting it into a `select` field is a type error; declare it by the field. A non-finite number and an
  integer beyond `Number.MAX_SAFE_INTEGER` throw `PbQueryError`: SQLite would store another integer than the bound value
  (`values()` binds it). Each declared value is read once and serialized as checked: no `toJSON()` of a row or of the array is called and
  undeclared properties are not sent. Use `jsonRows` for bulk
  inserts (`insertInto(T).select(select(src.a.as("a"), ...).from(src))`) and per-key updates
  (`set({ etag: fn.coalesce(scalar(select(src.etag.as("etag")).from(src).where(src.id.eq(T.id))), T.etag) })`), each
  one statement with one binding.
- Binding limit: every `values()` cell is one bound parameter, so an insert needs rows × columns bindings. Measured
  on PocketBase 0.40.6 (SQLite 3.53.4), 32766 bindings run and 32767 fail with `too many SQL variables`, writing
  nothing. pb-query never splits a statement: an oversized `values()` insert fails as one statement through the
  native error. Use `jsonRows` (one binding) for large batches, or split the rows yourself inside your own
  transaction.

## Escape hatches

- `sql<T>\`...\`` (SQL) and `filter\`...\`` (Record filter) tagged templates. Interpolated pb-query fields, tables
  and expressions render as quoted identifiers or compiled sub-expressions; every other value is bound as a
  parameter. A plain string is never turned into an identifier or SQL fragment.

  ```ts
  db.select(POSTS.title).from(POSTS).where(sql`instr(${POSTS.title}, ${needle}) > 0`);
  ```

- Selected raw columns need a runtime scan type: `sql\`...\`` is read as text (alias it only when typed as text,
  e.g. `sql<string>`), while `sql.int`, `sql.real`, `sql.bool` and `sql.text` read the column as INTEGER, NUMERIC,
  BOOLEAN or TEXT and type it `number | null`, `number | null`, `boolean | null` or `string | null`. Each accepts an
  optional narrowing type argument (`sql.real<Cents>\`...\``).

  ```ts
  db.select(POSTS.id, sql.int`length(${POSTS.title})`.as("titleLength")).from(POSTS).fetch();
  ```

- Tables referenced by interpolated fields, tables, expressions and conditions count toward the query's FROM/JOIN
  check, so a raw fragment over a table that is not in the query is a type error. A call with an explicit type
  argument (`sql<string>\`...\``, `sql.real<Cents>\`...\``) cannot carry those tables, so it accepts only scalar
  interpolations (string, number, boolean, Date); interpolate fields, tables, expressions or conditions through the
  forms without a type argument (`sql\`...\``, `sql.text\`...\``, `sql.int\`...\``, ...).

- Alias names (`alias()`, `.as()`, derived tables, `jsonRows`) must match `^[A-Za-z_][A-Za-z0-9_]*$` and are
  rejected with `InvalidIdentifierError` when declared. `createDbx` returns every such output key under its own name:
  PocketBase's `DynamicModel` renames or rejects some of them (`sF` becomes `sf`, `oAuth2` becomes `oauth2`, `_x` fails
  the request), so a query that selects one runs with the columns named `c0`, `c1`, ... and the rows are mapped back.
  `compile()` still shows the keys; raw text that refers to an output alias of such a query must repeat the expression.
  SQLite column names ignore case, so a derived table must not expose two keys that differ only in case.
- Native queries: `dbxExp` compiles a pb-query condition into a `$dbx.exp` value for your own `app.recordQuery()` or
  `app.db()` queries. A complete raw statement still goes through `app.db().newQuery(...)`; bind its values.

## Limits

- **Types are not runtime validation.** The generated types describe the export you generated from. Responses,
  values omitted by API rules and schema drift are not validated at runtime; regenerate (and run `pb-query check`
  in CI) when the schema changes.
- Unsupported behavior is a type error or a documented runtime error, never emulated: for example negating a
  `filter\`...\`` condition throws `PbQueryError`.
- Performance: [tests/perf/RESULTS.md](../../tests/perf/RESULTS.md) has the measured overhead of the JSVM adapters
  over hand-written dbx on PocketBase 0.40.6 (p50/p95 per query shape, the budget result of each, the paths that miss
  it and why); `npm run perf` in the repository reproduces it. Statement counts, SQL meaning and plans equal the
  hand-written queries for every measured shape.

See the [repository README](../../README.md) for the verified versions and unverified environments.
