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
| `pb-query` | Schema declarations (`collection`, `table`, `alias`, `f`), conditions (`and`, `or`, `not`), shared types and errors |
| `pb-query/filter` | Record filter builder and compiler: `recordQuery`, `path`, `via`, `filter` tag, `compileFilter`, `compileRecordQuery` |
| `pb-query/sql` | SQL builder and compiler: `select`, `selectDistinct`, aggregates, `fn.*`, subqueries, `keyset`, `sql` tag |
| `pb-query/sdk` | `createRecords(pb)`: async Record API adapter over your JS SDK client |
| `pb-query/jsvm` | `createRecords(app)` and `createDbx(app, $dbx)`: synchronous adapters for server hooks |
| `pb-query/codegen` | Node-only `generateSchemaModule` / `checkSchemaModule` |
| `pb-query` (bin) | CLI: `pb-query generate` / `pb-query check` |

## Schema generation

Export your collections from PocketBase (Dashboard → Settings → Export collections, or `GET /api/collections` as a
superuser) and generate a typed module inside your project:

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
separately; the per-field-kind storage mapping was checked against `PRAGMA table_info` on PocketBase 0.40.6.

### Manual declarations

For tables outside the export, declare them by hand with the same field constructors:

```ts
import { collection, f, table } from "pb-query";

export const NOTES = collection("notes", "base", { id: f.text({ required: true }), body: f.text(), tags: f.select(["a", "b"], { multi: true }) });
export const EVENTS = table("legacy_events", { id: f.text({ required: true }), kind: f.text() }); // SQL-only table or view
```

SQL-only tables work in `pb-query/sql` and `createDbx`; passing them to a Record API method is a type error.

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
  .fetchPage(1, 20); // { page, perPage, totalItems, totalPages, items }

const commented = await records.from(POSTS).where(via(COMMENTS.post, COMMENTS.message).any().contains("review")).fetchAll();
```

- `select` maps to `fields`, `expand` takes relation fields or `path(relation, ...)` paths, filters compile to
  `{:pN}` placeholders passed through `pb.filter(expression, params)`.
- `fetchPage(page, perPage)` returns the SDK list result unchanged, `fetchAll()` every match, `fetchFirst()` the
  first match or `null`, `fetchOne()` exactly one or throws `NoRowsError` / `TooManyRowsError`. SDK errors propagate
  unchanged.
- Expanded relations are optional in the result type because API rules can omit them.
- Writes: `records.create(POSTS, data)`, `records.update(POSTS, id, data)`, `records.delete(POSTS, id)` call the
  SDK's `create`/`update`/`delete`, so validation, hooks and API rules apply.

## Record API and SQL in server hooks (JSVM)

Bundle hook code to CommonJS and call it from a handler with the handler's app. Verified build paths: esbuild
(`format: "cjs"`, `target: "es2015"`, `platform: "neutral"`, `bundle: true`) and Vite library mode (`formats:
["cjs"]`, `target: "es2017"`).

```ts
// src/posts.ts, bundled to pb_hooks/lib/posts.js
import { createDbx, createRecords, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { count } from "pb-query/sql";
import { MEMBERS, POSTS } from "./generated/schema.js";

export function report(app: JsvmApp, dbx: JsvmDbx) {
  const latest = createRecords(app).select(POSTS.title).from(POSTS).orderBy(POSTS.created.desc()).fetchFirst();
  const rows = createDbx(app, dbx)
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
  return e.json(200, lib.report(e.app, $dbx));
});
```

- JSVM `createRecords(app)` has the same builder and fetch methods as the SDK adapter, synchronously, and returns
  plain objects. It runs with the server's direct access and does not apply API rules.
- `createDbx` runs selects through `app.db().select(...)` with `$dbx.exp` conditions, and compound or raw queries
  through `app.db().newQuery(sql).bind(params)`. `fetch()` returns all rows, `fetchFirst()` the first or `null`,
  `fetchOne()` exactly one or throws.
- Transactions: the library never opens one and never reads the global `$app`. Inside
  `app.runInTransaction((txApp) => { ... })` create the adapters from `txApp`.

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

Supported: `select`/`selectDistinct`, `innerJoin`/`leftJoin` with `on`, `alias(table, name)`, `where`, `groupBy`,
`having`, `orderBy`, `limit`, `offset`, `union`/`unionAll`, `exists`/`notExists`, `field.in(subquery)`,
`scalar(subquery)`, `count`/`countDistinct`/`sum`/`min`/`max`/`avg`, `fn.lower`, `upper`, `trim`, `length`,
`substr`, `replace`, `abs`, `round`, `coalesce`, `nullif`, `date`, `datetime`, `strftime`, and
`keyset([POSTS.score.desc(), POSTS.id.asc()], { score, id })` for keyset paging.

Result types: fields keyed by name or `.as(alias)` (duplicate keys are a type error until aliased), LEFT JOIN
columns `T | null`, `count` is `number`, `sum`/`min`/`max` are `T | null`, `avg` is `number | null`. Referencing a
table that is not in FROM/JOIN is a type error. Parameter names are allocated per `compile()` call, shared across
subqueries, and compiling the same query twice gives identical output.

### SQL writes (server only)

```ts
const db = createDbx(app, dbx);
db.insertInto(TEAMS).values([{ title: "a" }, { title: "b" }]).execute();
db.update(TEAMS).set({ title: "x" }).where(TEAMS.id.eq(id)).execute();
db.deleteFrom(TEAMS).where(TEAMS.title.startsWith("tmp-")).execute();
```

**SQL writes bypass Record validation, hooks and API rules.** Use `createRecords(...).create/update/delete` when
those must run. An `update`/`delete` without a condition, or with an empty condition, throws `UnsafeWriteError`
before executing unless `.allRows()` is called; writes to auth collections and PocketBase system tables (names
starting with `_`) throw unless `.allowProtectedTable()` is called. `pb-query/sdk` has no SQL execution at all;
authorization and policy decisions stay in your application.

## Escape hatches

- `sql<T>\`...\`` (SQL) and `filter\`...\`` (Record filter) tagged templates. Interpolated pb-query fields, tables
  and expressions render as quoted identifiers or compiled sub-expressions; every other value is bound as a
  parameter. A plain string is never turned into an identifier or SQL fragment.

  ```ts
  db.select(POSTS.title).from(POSTS).where(sql`${POSTS.title} IN (SELECT title FROM posts_fts WHERE posts_fts MATCH ${term})`);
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

- Alias names (`alias()`, `.as()`) must match `^[A-Za-z_][A-Za-z0-9_]*$` and are rejected with
  `InvalidIdentifierError` when declared.
- There is no API that compiles or executes a complete raw statement; use `app.db().newQuery(...)` directly for
  that, and bind its values.

## Limits

- **Types are not runtime validation.** The generated types describe the export you generated from. Responses,
  values omitted by API rules and schema drift are not validated at runtime; regenerate (and run `pb-query check`
  in CI) when the schema changes.
- Unsupported behavior is a type error or a documented runtime error, never emulated: for example negating a
  `filter\`...\`` condition throws `PbQueryError`.
- No query or speed benefit over hand-written dbx is claimed; query plans of representative queries were compared
  with `EXPLAIN QUERY PLAN` only.

See the [repository README](../../README.md) for the verified versions and unverified environments.
