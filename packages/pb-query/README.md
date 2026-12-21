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
| `pb-query` | Schema declarations (`collection`, `table`, `alias`, `dynamicCollection`, `f`), conditions (`and`, `or`, `not`), `nameOf`, `collectionIdOf`, `dateToMs`, Record sorts and projections (`asc`, `desc`, `randomSort`, `rowidSort`, `allFields`, `excerpt`, `pick`), shared types and errors |
| `pb-query/filter` | Record filter and rule builder and compiler: `recordQuery`, `path`, `via`, comparison functions (`eq` ... `anyNotLike`), `macro`, filter functions and modifiers, `collectionRef`, `request`, `compileRule`, `filter` tag, `compileFilter`, `compileRecordQuery` |
| `pb-query/sql` | SQL builder and compiler: `select`, `selectDistinct`, aggregates, `fn.*`, `add`/`sub`/`mul`/`div`/`neg`, `caseWhen`, subqueries, derived tables, `jsonRows`, `keyset`, `sql` tag |
| `pb-query/sdk` | `createRecords(pb)`, `createAuth(pb)`, `createBatch(pb)`, `createFiles(pb)`, `createRealtime(pb)` and `createCollections(pb)`: async adapters over your JS SDK client |
| `pb-query/jsvm` | `createRecords(app)`, `createDbx(app)`, `createContext(app)`, `createRecordSql(app)`, `createCollections(app)`, `createAuthRecords(app)`, `createUnsafeRecords(app)`, `getField`, `setField`, `dbxExp(...)` and `prepareDbxExp(...)`: synchronous adapters for server hooks |
| `pb-query/codegen` | Node-only `generateSchemaModule` / `checkSchemaModule` / `normalizeSchema` |
| `pb-query` (bin) | CLI: `pb-query generate` / `pb-query check` / `pb-query normalize` |

Coming from native PocketBase calls: [docs/porting-from-native.md](docs/porting-from-native.md) lists each call next to its pb-query
form. Runnable code is in [examples/pb-query](../../examples/pb-query). After an update from 0.6.0 read
[Behavior changes after 0.6.0](#behavior-changes-after-060).

### What runs where

pb-query never emulates a feature in a runtime that lacks it. "-" is a type error, a missing method or a `PbQueryError`.

| Feature | JS SDK (`pb-query/sdk`) | Hooks (`pb-query/jsvm`) |
| --- | --- | --- |
| Record queries, filters, expand, sort | `createRecords(pb)` | `createRecords(app)` |
| Parts of fields: `allFields`, `excerpt`, `pick` | yes | - |
| `@collection` references | superusers, inside `superuserFilter()` | yes |
| `@request` operands | superusers, inside `superuserFilter()` | in `canAccess()` and `compileRule()`, not in queries |
| Create, update, delete, field modifiers, files | by ID | by ID or with a loaded native Record |
| Native Records, `build`, `load`, `validate`, `save`, finders | - | `createRecords(app)`, `createRecordSql(app)` |
| Sign-in and the other auth requests | `createAuth(pb)` | - |
| External auths, MFAs, OTPs, auth origins | external auths of a user: `createAuth(pb)` | `createAuthRecords(app)` |
| Several writes as one unit | `createBatch(pb)` | PocketBase's `app.runInTransaction()` |
| File URLs and tokens, record realtime | `createFiles(pb)`, `createRealtime(pb)` | - |
| Live collection metadata and rules | `createCollections(pb)`, superusers | `createCollections(app)` |
| Rule text: `compileRule()` | no runtime needed | no runtime needed |
| SQL through dbx | - | `createDbx(app)`, `createSchemaSql(app)` |
| Bypasses and secrets | - | `createUnsafeRecords(app)` |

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

A field definition also holds the field's settings from the schema file under PocketBase's names, for example
`POSTS.cover.node.spec.maxSize`, as they are in the file: `false`, `0`, `""` and `[]` included. Such a value is PocketBase's way to say that
the setting is not set, except for `min` and `max` of a number field, where `0` is a limit of zero. A limit that the file gives as
`null` is not set and is left out. pb-query enforces none of them. Rules, secrets and other server options are never copied.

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

### Collection IDs

`collectionIdOf(POSTS)` returns the collection ID of the `pb_schema.json` the module was generated from, for file URLs and
`_externalAuths` conditions. It is a snapshot: another environment can have another ID for the same collection, so generate a
module there or read the live one with `createCollections(app).get(POSTS).id`. A declaration without an ID, such as a module
generated by 0.6.0 or a manual one, is a type error and throws `PbQueryError`; the name is never returned instead.

### Collections known at run time only

`dynamicCollection(name, kind, fieldNames)` declares a collection whose schema you do not know when you write the code. All
values except `id` are `unknown`. Its fields sort with `asc()` and `desc()` and compare with the functions of `pb-query/filter`:

```ts
const TARGET = dynamicCollection("notes", "base", ["label"]);
const notes = await createRecords(pb).from(TARGET).where(eq(TARGET.label, "a")).fetchAll();
```

It works in hooks too. There `select()`, the `select` of an expand and `getField()` read a field by the kind the live collection
gives it, so the text `"123"` stays a text. Hidden, password and missing fields throw `PbQueryError`. Where the fields are known,
use a generated module or `collection()`.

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
  no operator methods: in Record filters compare `jsonPath()`, in SQL use the JSON functions. Using an operator a kind does not support is a type error.
- Field methods are called on their field (`POSTS.title.eq(x)`); a method detached from its field is not supported. The
  same holds for select and union builders (`query.where(...)`, `query.fetch()`): a detached call throws `TypeError`.
  The methods of `createDbx(...)` itself can be destructured (`const { select, insertInto } = createDbx(app)`).

### Record filters: the whole grammar

The field methods above work in Record filters and in SQL. `pb-query/filter` adds the rest of PocketBase's filter language as
functions for Record queries. Both sides take a field, a `path()` or `via()` field, a value or another operand:

```ts
import { anyEq, collectionRef, each, eq, geoDistance, gte, jsonPath, lat, like, lon, lower, lt, macro, via } from "pb-query/filter";

eq(POSTS.title, POSTS.body); // field with field
gte(POSTS.created, macro.todayStart); // date macros, in UTC
eq(lower(POSTS.title), "hello"); // also length() and each() of select, relation and file fields
eq(jsonPath(POSTS.meta, "list", 0, "name"), "a"); // a key of a JSON field
lt(geoDistance(lon(POSTS.location), lat(POSTS.location), 127, 37.5), 10); // kilometres
anyEq(via(COMMENTS.post, COMMENTS.message), "hi"); // one of several values
anyEq(collectionRef(TEAMS)(TEAMS.title), POSTS.title); // @collection.teams.title
```

- `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `like` and `notLike` need every value to match when an operand has several; `anyEq` ...
  `anyNotLike` need one. Also `strftime()`, and `comment(condition, text)` for a `//` comment.
- `null`, `true` and `false` are written as literals and other values are bound, so no value becomes syntax. `like` passes `%` and `_`
  on as wildcards; `contains`, `startsWith` and `endsWith` escape them.
- `@collection` references work in hooks. PocketBase lets only superusers send them over HTTP, so an SDK query needs
  `superuserFilter(condition)`. Without it the query is a type error and throws before the request.
- A bound text with a control character such as U+0001 matches nothing, in hooks and through the SDK. One with U+2028 matches nothing in
  hooks. Native `app.findRecordsByFilter` and `pb.filter` behave the same, because of how PocketBase quotes a parameter.

### Collection rules

`compileRule(COLLECTION, kind, rule)` returns the text of a rule for a migration or the dashboard. It saves nothing:

```ts
import { compileRule, eq, isset, publicRule, request } from "pb-query/filter";

compileRule(POSTS, "update", and(eq(POSTS.author, request.auth.id), not(isset(request.body(POSTS.published)))));
compileRule(POSTS, "list", publicRule); // "": everyone
compileRule(POSTS, "delete", null); // null: superusers only
```

- `request` has `context`, `method`, `query(name)`, `headers(name)`, `auth.id`, `auth(USERS)(USERS.name)` and `body(field)`. `isset()` and
  `changed()` are conditions.
- An empty condition such as `and()` throws, so a dropped operand cannot open a rule by accident. `publicRule` says it on purpose.
- `null` is refused for the `"mfa"` rule: PocketBase stores it as the empty rule, which asks everyone for MFA.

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
- Every terminal takes the request options of your client last: `headers`, `query`, `fetch`, `requestKey`, `signal` and so on, for example
  `getFirstListItem({ requestKey: null })` or `fetchAll({ batch: 200 })`. `filter`, `sort`, `fields` and `expand` are type errors there,
  because the query compiles them. Your option objects are copied, not changed.
- `getFirstListItem()` gives the first match or rejects with the SDK's 404 error, next to `fetchFirst()` and `fetchOne()`.
- `select()` and the `select` of an expand also take `allFields(POSTS)`, `excerpt(POSTS.body, 200, true)` and
  `pick(POSTS.location, "lon")`. `orderBy()` also takes `randomSort`, `rowidSort.desc()` and `asc()` or `desc()` of a `jsonPath()`, `length()`
  and the like.
- A write can answer with selected fields and relations:
  `records.select(POSTS.id).from(POSTS).expand(POSTS.author).create({ title })`, and `.update(id, data)`.
- `deleteWithResult(POSTS, id)` resolves to the SDK's boolean; `delete` resolves to nothing.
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

  Other combinations and versions are not verified. `create` and `update` also take a `FormData`, which is passed on unchecked.
  `Blob` and `File` are global types: compile SDK code with the DOM lib or `@types/node`, as the `pocketbase`
  package's own declarations require. JSVM and SQL code need neither.

- Field modifiers are typed keys of create and update data in both runtimes: `"tags+"`, `"+tags"` and `"tags-"` for multiple fields,
  `"score+"` and `"score-"` for numbers, `"slug:autogenerate"` for text with a pattern. PocketBase applies shorter keys first, but does not
  fix the order of keys of equal length on one field in one payload: `{ "tags+": "a", "tags-": "a" }` can store either result.

### Sign-in: createAuth

```ts
const auth = createAuth(pb);
const { record, token, meta } = await auth.authWithOAuth2(USERS, { provider: "google" });
await auth.authRefresh(USERS);
```

`createAuth(pb)` has the auth methods of the SDK's record service with the auth collection as first argument. Each call is the one SDK call:
tokens, `pb.authStore`, callbacks, cancellation and errors stay the SDK's. `record` is typed by the collection, with `email` and hidden
fields optional. Base and view collections and `table()` are type errors and throw `PbQueryError`.

### Several writes in one request: createBatch

```ts
const [post, comment] = await createBatch(pb)
  .update(POSTS, id, { published: true }, { returning: recordQuery().select(POSTS.id, POSTS.title).from(POSTS) })
  .create(COMMENTS, { post: id, message })
  .send(); // post.body.title, comment.body.id
```

Each step returns a new batch, only `send()` makes a request, and one failing item rejects with the SDK's error and stores nothing. The
server's settings must allow batch requests. Each step also changes the type of the batch, so a batch that is filled in a loop needs a
variable with an array type:

```ts
let batch: SdkBatch<SdkBatchResult<ReadOf<typeof POSTS>>[], PocketBase> = createBatch(pb);
for (const title of titles) batch = batch.create(POSTS, { title });
const created = await batch.send();
```

PocketBase adds the random suffix of a file name twice to files uploaded in a batch (`first_<10>_<10>.txt`), in native batches too. Read
the stored name from the response.

### File URLs and tokens: createFiles

```ts
const files = createFiles(pb);
files.url(POSTS, post, POSTS.cover, post.cover, { thumb: "100x100", token: await files.token() });
```

`url()` sends no request. It uses the `collectionId` of the response, else the ID of the schema snapshot, never the collection name. `thumb`
takes the sizes the field is configured with and `100x100`.

### Realtime: createRealtime

```ts
const returning = recordQuery().select(POSTS.title).from(POSTS).where(POSTS.status.eq("live"));
const stop = await createRealtime(pb).subscribe(POSTS, "*", ({ action, record }) => show(action, record.title), { returning });
await stop(); // removes this listener
```

PocketBase and its SDK behave in these ways with and without pb-query:

- `unsubscribe(POSTS)` without a topic also ends subscriptions of collections whose names start with the same text, such as
  `posts_archive`. Use the function `subscribe()` resolves to, or name the topic.
- A subscription to a view succeeds but gets no events.
- A filter that refers to a collection whose list rule is `null` gets no events and no error, for superusers too.

### Live collection metadata

`createCollections(pb)` of `pb-query/sdk`, for superusers, and `createCollections(app)` of `pb-query/jsvm` read the collection as it is now:
`get(POSTS)` gives ID, name, kind and fields, `rules(POSTS)` the rules as `null` (superusers only), `""` (everyone) or the stored text.
Reading a rule decides no access; in hooks `createRecords(app).canAccess(record, info, rule)` does.

The SDK lists filter and sort by the fields of `COLLECTION_METADATA` (`id`, `name`, `type`, `system`, `created`, `updated`), with
their values bound: `fetchPage(1, 20, { where: eq(COLLECTION_METADATA.system, false), orderBy: [COLLECTION_METADATA.name.asc()] })`,
`fetchAll({ where })` and `getFirstListItem(eq(COLLECTION_METADATA.name, "posts"))`. Options with `where` or `orderBy` take no `filter`
or `sort` text, at the top, in `query` or in `params`, and `orderBy` takes field sorts only. `COLLECTION_METADATA` holds the fields alone: it is
no collection, so record reads and writes refuse it.

The hook version makes one lookup in PocketBase's collection cache per call and keeps nothing itself. Inside `runInTransaction` create it from
`txApp`. Measured on 0.40.6: a collection saved in a transaction shows in that cache at once, for the outer app too and before the commit,
and the old one is back after a rollback.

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
- PocketBase's own declarations work too, with and without `strict`: every factory takes `core.App` (`e.app`, a `txApp`),
  and every method, `getField` and `setField` take `core.Record` (`e.record`, `e.auth`), without a cast. Put
  `/// <reference path="../pb_data/types.d.ts" />` into the hook source, with the path to the file PocketBase writes, and type the
  parameter as `app: core.App`. Field types of results need `strict`.

  ```ts
  /// <reference path="../pb_data/types.d.ts" />
  export function publish(app: core.App, post: core.Record) {
    createContext(app).records.update(POSTS, post, { published: true }, { returning: "none" });
  }
  ```

  Your own functions can take `JsvmRecordsAppInput`, `JsvmRecordInput` and `JsvmWritableRecordInput`, which both kinds of types fit.
  Without PocketBase's file, type the parameter as `app: JsvmApp` from `pb-query/jsvm`, as above.
- A native Record of pb-query (`NativeRecord<C>`) fits an application's own Record interface without a cast only if that interface does not
  require auth members, such as `email()`, of Records of base collections or of expanded ones. Only Records of auth collections have them.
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
- `{ helpers }` takes the helpers of both adapters. `createRecordSql` is not included; create it where needed with
  `createRecordSql(app)`.

### Record API adapter (plain objects)

- JSVM `createRecords(app)` has the same builder and fetch methods as the SDK adapter, synchronously, and returns
  plain objects. It runs with the server's direct access and does not apply API rules.
- `create(C, data)` finds the collection with `app.findCachedCollectionByNameOrId`; measured on PocketBase 0.40.6 it
  logs only the INSERT, with no `_collections` SELECT. That is PocketBase's own collection cache: a collection changed
  earlier in the same request, before PocketBase refreshes the cache, is not supported.
- `update(C, id, data)` reads the record with `findRecordById` and saves it. `update(C, record, data)` saves a Record
  you already hold (`e.record`, `e.auth`, a `createRecordSql` result) without reading it again. It throws
  `PbQueryError` before `set`/`save` when the record's collection is not `C`, then runs `app.save` with validation and
  hooks on the app you passed (`txApp` inside a transaction).
- Data takes the modifier keys (`"tags+"`, `"score-"`) and, for file fields, stored names and native files such as
  `$filesystem.fileFromPath(path)` or `e.findUploadedFiles(key)`. Keys whose value is `undefined` are skipped; `null` and empty values clear.
- `update` and `save` save as a plain `app.save` does. See [Which columns a save writes](#which-columns-a-save-writes).
- `delete(C, id)` reads the record and deletes it. `delete(C, record)` passes the loaded Record itself to `app.delete`, without a re-read.
- `create` and `update` take an optional last argument `{ returning }` that chooses the result. The save itself is the
  same in every mode: same `set` calls, one `app.save`, same validation, hooks, SQL and rollback.

| `returning` | result | use it when |
| --- | --- | --- |
| `"plain"` (default) | plain object, `ReadOf<C>`: JSON parsed, multi values as arrays, no hidden fields | you read the saved values or send them as JSON |
| `"native"` | the saved native Record itself, `NativeRecord<C>` | you pass the Record on to PocketBase (another save, `e.json`) |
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

### Native Records step by step

```ts
const records = createRecords(app);
const post = records.findById(POSTS, id); // throws the native error when it is missing
if (getField(post, POSTS.status) === "review") {
  setField(post, POSTS.status, "live");
  setField(post, POSTS.tags, "news", "append");
  records.save(POSTS, post); // the same object, no second read
}
```

- Finders: `findById`, `findByIds`, `findAll`, `findFirstByData`, `findFirstByFilter`, `findByFilter`, `findByViewFile`, `count`, and for
  auth collections `findByEmail` and `findByToken`. Each is one native call with native Records, order and errors. `findAll` and `count` take SQL
  conditions, the `...ByFilter` ones Record conditions.
- `select(POSTS.id, POSTS.title).findById(POSTS, id)` and `.findByIds(POSTS, ids)` read those columns only. They return frozen plain objects,
  which `update`, `save` and `delete` refuse.
- `build(POSTS, data)` makes a new Record, `load` sets data on one, `validate` runs PocketBase's validation and `save` stores it.
- `getField` and `setField` read and write by field object with plain values: JSON decoded, dates as text.
- `select()`, the column-subset finders and `getField()` refuse a password and the token key of an auth collection. Other hidden fields can be
  selected by name, because hooks run with full access: do not send them on.
- `expand(POSTS, recordOrRecords, [POSTS.author])` loads relations into native Records. The map it returns holds the paths that failed and no
  others, so read an entry with `?.`: `failed.author?.error()`. Only projects with `noUncheckedIndexedAccess` get a type error without it;
  in others `failed.author.error()` compiles and throws when nothing failed.
- `canAccess(record, e.requestInfo(), rule)` is PocketBase's own decision for a rule value or a condition.
- `createAuthRecords(app)` reads and deletes the external auths, MFAs, OTPs and auth origins of a user under PocketBase's method names.
- A nested `txApp.runInTransaction()` has no savepoint: an error of the inner call that you catch does not undo its writes.

#### Which columns a save writes

`update` and `save` of `createRecords(app)` save a stored Record as a plain `app.save` does: every column, so a value set back is written inside
a transaction, after its commit and after a rollback, without a re-read. A Record that your own query read with a column subset has no values for
the columns it did not read, and a full save clears them. pb-query cannot recognize such a Record, so mark it yourself: call PocketBase's
`record.ignoreUnchangedFields(true)` before the save, and only the changed columns are written. Columns the subset did not read, and those another
writer changed after your read, then keep their values.

#### Bypasses and secrets: createUnsafeRecords

What skips validation or visibility, or gives a secret, is in `createUnsafeRecords(app)` only. `createContext` and `NativeRecord` have none of it.

- `tokenKey(USERS, user)`, `passwordHash(USERS, user, USERS.password)` and `getRaw(USERS, user, field)` read what `select()` and `getField()`
  refuse. `fieldsData(POSTS, record)` is here too, because it holds hidden fields and the token key. Never send these values.
- `saveNoValidate(POSTS, record)` writes every column by default, as native does, so it clears the columns a Record read with a column subset does
  not have. On a Record on which you set `ignoreUnchangedFields(true)`, it writes the changed columns
  only and unread columns keep their values. In neither case does it refresh the values that later changes are compared with.
- `truncate(POSTS)` deletes every record of the collection and cannot be undone after the commit.

### Native Records: createRecordSql and dbxExp

```ts
import { nameOf } from "pb-query";
import { createRecordSql, dbxExp } from "pb-query/jsvm";

const posts = createRecordSql(app).from(POSTS).where(POSTS.score.gt(1)).orderBy(POSTS.score.desc()).limit(10).fetch();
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

- `createRecordSql(app)` reads the hook's `$dbx` global each time a query runs (never when created); in code without
  that global, or to use another dbx, pass it: `createRecordSql(app, dbx, options?)`. A second argument with an `exp`
  function is the dbx, anything else the options (`createRecordSql(app, { helpers })`). With neither a dbx nor the
  global, a run throws `PbQueryError` naming `$dbx`. `dbxExp` and `PreparedDbxExp.bind` still take the dbx explicitly.
  See [the decision record](docs/decisions/api-01-create-record-sql-dbx.md).
- `createRecordSql(app).from(C)` takes a Record API collection (SQL-only tables are type errors), `where()`
  with SQL conditions on `C` (subqueries allowed), `orderBy()` with field sorts of `C`, `limit`/`offset`, and
  `fetch`/`fetchFirst`/`fetchOne` with the usual cardinality. It runs one `app.recordQuery(<name>)` with one
  `andWhere($dbx.exp(sql, params))` and returns native Records, with no plain conversion and no re-read. Measured on
  PocketBase 0.40.6 its response is byte-identical to the hand-written `recordQuery`.
- It always reads full rows; there is no projection. A Record loaded from a column subset serializes every
  unselected field as a zero value, and a plain `app.save()` on it overwrites those columns with zero values (measured on
  0.40.6; `createRecords(app).save()` does not, see above). Read a projection as plain objects through `createDbx` instead.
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
- Expressions (`collate`, `fn.*`, arithmetic and the other `SqlExpr` builders; bare fields do not have these methods)
  also have `inTable(table)`/`notInTable(table)`, rendering `x [NOT] IN table` by the table's stored name
  (`schema.name` for an `inSchema()` table), and `inTableFunction(source)`/`notInTableFunction(source)`, rendering
  `x [NOT] IN name(args)` for a table-valued function source such as `pragmaTable.compileOptions().as("o")`, with its
  arguments bound as the source binds them. SQLite requires the right side to have one column and reports its own
  error otherwise.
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

### Literals, BLOB values and CAST

```ts
import { cast, literal, select } from "pb-query/sql";

select(literal("draft").as("state"), cast(POSTS.score, "TEXT").as("score")).from(POSTS);
db.update(POSTS).set({ score: cast("9007199254740993", "INTEGER") }).where(POSTS.id.eq(id)).execute();
db.select(cast(POSTS.score, "TEXT").as("exact")).from(POSTS).fetch(); // [{ exact: "9007199254740993" }]
db.select(cast(new Uint8Array([0, 255, 65]), "BLOB").as("bytes")).from(POSTS).fetch(); // bytes: Uint8Array
```

- `literal(value)` writes a constant into the SQL text instead of binding it: strings single-quoted with doubled
  quotes, finite numbers (integers only within +/-(2^53-1)), booleans as `1`/`0`, `NULL`, and a `Uint8Array` as
  `X'hex'` (copied when the literal is built). Anything else (`NaN`, `Infinity`, larger integers, `ArrayBuffer`,
  arrays, dates, objects) throws `PbQueryError` while building, and so does a string holding `{:name}`, `{{...}}` or
  `[[...]]`, because dbx rewrites those tokens even inside quoted SQL text. Plain values everywhere else stay bound as
  `{:pN}`.
- `cast(x, type)` renders `CAST(x AS type)` for `TEXT`, `INTEGER`, `REAL`, `NUMERIC` and `BLOB` (other names throw
  `InvalidIdentifierError`). The result type is `string`, `number` or `Uint8Array`; NULL-ability follows `x`. A plain
  `x` is bound.
- Integers beyond +/-(2^53-1) have no exact JS number. Write them with `cast("<decimal digits>", "INTEGER")` and read
  them with `cast(x, "TEXT")`, which returns the exact decimal string. A plain read still scans a `number`, so it is
  rounded (9007199254740993 reads as 9007199254740992).
- A `Uint8Array` binds as a BLOB; an `ArrayBuffer` or an array throws `PbQueryError` before anything runs. A
  zero-length `Uint8Array` value also throws, because PocketBase binds it as NULL; write an empty BLOB as
  `literal(new Uint8Array(0))`. A selected
  BLOB column (`cast(..., "BLOB")`, a `Uint8Array` literal or value) compiles as `hex(x)` under its output name and
  `createDbx` returns it as a `Uint8Array`; a nullable one compiles as `CASE WHEN x IS NULL THEN NULL ELSE hex(x) END`,
  so SQL NULL returns `null` and a zero-length BLOB an empty `Uint8Array`. Only the executed statement's result
  columns are wrapped, never a subquery's; a derived table's BLOB column stays a BLOB, so the outer query wraps it and
  returns a `Uint8Array`.

### SELECT sources: no FROM, wildcards, VALUES, FROM lists, join groups, index hints

```ts
import { add, indexedBy, joinGroup, literal, notIndexed, select, star, starOf, values } from "pb-query/sql";

select(literal(1).as("one"), add(2, 3).as("sum")).compile(); // SELECT 1 AS one, (? + ?) AS sum
db.select(star()).from(POSTS).leftJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)); // fails: both declare id
db.select(starOf(POSTS), MEMBERS.nickname).from(POSTS).innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).fetch();
db.values(["a", 1], ["b", literal(null)]).fetch(); // [{ column1: "a", column2: 1 }, { column1: "b", column2: null }]
const v = values(["a", 1], ["b", 2]).as("v");
select(v.column1, POSTS.id).from(v, POSTS).where(POSTS.title.eq(v.column1));
select(POSTS.id).from(POSTS).leftJoin(joinGroup(MEMBERS).innerJoin(TEAMS).on(TEAMS.id.eq(MEMBERS.team))).on(MEMBERS.id.eq(POSTS.author));
select(POSTS.id).from(indexedBy(POSTS, "idx_posts_status")).where(POSTS.status.eq("live"));
select(POSTS.id).from(notIndexed(POSTS));
```

- `select(...)`/`selectDistinct(...)` (and `db.select(...)`) run without `from()`: `compile()`, `where()`, `as()`,
  `union()`/`unionAll()` and `fetch`/`fetchFirst`/`fetchOne` work as on any select; a column of a table not in a
  `from()` is a type error. Joins need `from()` (calling one without it throws `PbQueryError`).
- `star()` renders `*` and `starOf(source)` renders `alias.*` for a table, collection or derived table. Their output
  keys and types are the declared columns of the sources (`star()`: every FROM and JOIN source), null on a LEFT JOIN
  side. Columns the database has but the declaration lacks are not read. A key repeated by a wildcard is a type error
  on `compile`/`fetch` and throws `PbQueryError` when the source is added; `star()` cannot cover a `jsonRows()` source.
  A wildcard that covers an output key the scan cannot read by name, or a BLOB column, is rendered as its declared
  columns instead of `*`.
- `values(...rows)` (and `db.values(...rows)`) builds `VALUES (...), (...)` with the output columns `column1`..`columnN`:
  plain cells are bound, `literal(null)` writes NULL, every row needs the same number of cells and each column one kind
  of value. Use it as a query or, through `.as(alias)`, as a derived table. SQLite takes no `LIMIT` on a bare `VALUES`,
  so `fetchFirst`/`fetchOne` read all rows.
- `from(a, b, ...)` renders `FROM a, b, ...`; every alias must be new.
- `joinGroup(source)` builds a parenthesized join, `(a JOIN b ON ...)`, with `innerJoin`/`leftJoin`/`crossJoin`; use it in
  `from()` or a join. Columns inside a LEFT JOINed group, and those a LEFT JOIN inside the group null-extends, are
  nullable.
- `indexedBy(table, index)` renders `table INDEXED BY index` (the index name must be an identifier; SQLite fails the
  query when the index does not exist or cannot be used) and `notIndexed(table)` renders `NOT INDEXED`. Both take a
  `table()`/`collection()` declaration and keep its alias and columns.
- `inSchema(schema, table)` (from `pb-query`) returns the same table, typed the same, qualified by `schema` (a plain
  identifier, never bound; `PbQueryError` otherwise, for example `inSchema("main", POSTS)`). As a FROM or JOIN source,
  `indexedBy()` argument, `inTable()` operand or `insertInto`/`insertOr`/`replaceInto`/`update`/`updateOr`/`deleteFrom`
  target it renders `schema.name`, and its columns, wherever the table is named by its name, render
  `schema.name.column` (an `alias()` of it keeps rendering `alias.column`; RETURNING items render `name.column`,
  because SQLite does not resolve a schema there). The write guards judge the base name: an auth collection or a `_`
  table still needs `.allowProtectedTable()`, and an UPDATE/DELETE without WHERE still needs `.allRows()`.

### RIGHT, FULL and NATURAL joins, USING and joins without ON

```ts
db.select(POSTS.title, MEMBERS.nickname).from(POSTS).rightJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).fetch(); // title: string | null
db.select(POSTS.title, MEMBERS.nickname).from(POSTS).fullJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).fetch(); // both nullable
db.select(star()).from(A).rightJoin(B).using("k").fetch(); // one k column; an unmatched B row gives B's k
db.select(star()).from(A).naturalLeftJoin(B).fetch(); // USING the columns A and B both declare
select(POSTS.id, MEMBERS.id.as("member")).from(POSTS).crossJoin(MEMBERS).withoutOn(); // CROSS JOIN without ON
```

- `rightJoin(T)` and `fullJoin(T)` (also on `createDbx` selects) take `.on(condition)`, `.using(...columns)` or
  `.withoutOn()` like `innerJoin`/`leftJoin`/`crossJoin`, which take `.using` and `.withoutOn` too. A RIGHT JOIN makes
  every source already in the query nullable, a FULL JOIN those and the joined source; a later RIGHT or FULL JOIN
  null-extends earlier joins in the same way. `on(and())` still renders `ON 1 = 1`; `withoutOn()` renders no constraint.
- `using("a", "b")` renders `USING (a, b)`. Each column must be declared both by the joined source and by a source
  already in the query (a type error, and `PbQueryError` at runtime; the name must be an identifier). `naturalJoin`,
  `naturalLeftJoin`, `naturalRightJoin` and `naturalFullJoin` render `NATURAL [LEFT|RIGHT|FULL] JOIN` and merge the
  columns both sides declare.
- `star()` reads a merged column once, as SQLite does. After an inner or LEFT join it is the left source's column. After
  a RIGHT or FULL join an unmatched right row gives the right source's value, so the column is typed as the union of
  both columns' types, nullable when the right column is (RIGHT) or either column is (FULL). If the two columns scan as
  different kinds (text and number, for example), `star()` over that join is a type error and throws `PbQueryError`:
  select the source-qualified columns (`A.k`, `B.k`) instead. Columns read through a source, `A.k` or `starOf(A)`, keep
  that source's type and null extension. The DSL has no unqualified column reference, so `star()` is the only way to
  read a merged column.
- Limits: SQLite merges a NATURAL join over the columns the tables really have, pb-query over the declared ones.
  Declare every column of both sides, or join derived tables that select the columns to compare; two PocketBase
  collections both have `id`, so a NATURAL join of two collections also compares ids. The new join kinds are not
  available inside `joinGroup()`.

### INTERSECT, EXCEPT, compound ORDER BY, NULLS FIRST/LAST and paging expressions

```ts
import { add, scalar, count, select } from "pb-query/sql";

db.select(POSTS.title).from(POSTS).limit(2).intersect(select(DRAFTS.title).from(DRAFTS)).fetch(); // LIMIT 2 stays in its branch
db.select(POSTS.title).from(POSTS).except(select(DRAFTS.title).from(DRAFTS)).orderBy("title").limit(3).fetch();
union.orderBy({ key: "score", direction: "desc", nulls: "last" }, "title");
select(POSTS.title).from(POSTS).orderBy(POSTS.score.desc().nullsLast());
select(POSTS.title).from(POSTS).limit(add(1, 1)).offset(scalar(select(count().as("n")).from(DRAFTS)));
```

- `intersect(query)` and `except(query)` sit next to `union`/`unionAll` on selects, compounds and `createDbx` builders,
  with the same row typing. SQLite applies compound operators left to right. A member with its own `orderBy`, `limit` or
  `offset` is still wrapped as `SELECT * FROM (...)`, so its limit stays per branch; the compound's `limit`/`offset` and
  its `orderBy` apply to the whole result after the last member.
- A `values(...)` query (or `db.values(...)`) can be the member of a select's `union`/`unionAll`/`intersect`/`except`:
  its columns match the select's by position, so each column's value type must fit the select's column at that position
  (a type error otherwise; a select with `star()` has no positional column types and takes no VALUES member). At runtime
  the member must have the same number of columns and the same scan kinds (a column of NULL cells fits any), or
  `PbQueryError` is thrown. SQLite accepts no ORDER BY or LIMIT after a bare `VALUES`, so a trailing VALUES member of a
  compound with `orderBy`/`limit`/`offset` (or read by `fetchFirst`/`fetchOne`) renders as `SELECT * FROM (VALUES ...)`.
  Every compound step checks a VALUES member this way: `SqlCompound`/`DbxCompound` carry the first member's column types
  as a third type parameter.
- A compound's `orderBy(...terms)` takes output keys (`"title"`, ascending) or `{ key, direction?, nulls? }`. A key that
  is not an output column is a type error and throws `PbQueryError`.
- `sort.nullsFirst()` / `sort.nullsLast()` add `NULLS FIRST`/`NULLS LAST` to a field or expression sort and return a
  new sort. They are SQL-only: the Record API `orderBy()` rejects them as a type error.
- `limit()`/`offset()` take a non-negative safe integer, rendered literally (a negative or fractional count throws
  `PbQueryError`), or a numeric expression over no column of the query, such as `add(1, 1)` or a scalar subquery, which
  binds its values. `fetchFirst()` keeps an expression limit and reads the first row of its result; `fetchOne()` replaces
  any limit with 2, as before.

### WITH and WITH RECURSIVE

```ts
import { add, cte, literal, recursiveCte, select, withCtes } from "pb-query/sql";

const top = cte("top", select(POSTS.id, POSTS.score).from(POSTS).where(POSTS.score.gte(2)));
const doubled = cte("doubled", select(top.id, add(top.score, top.score).as("twice")).from(top), { materialized: true });
db.withCtes(top, doubled).select(doubled.id, doubled.twice).from(doubled).fetch();

// Walk the parents of one node: anchor UNION ALL a member that reads the CTE itself.
const ancestors = recursiveCte("anc", select(NODES.id, NODES.parent).from(NODES).where(NODES.id.eq(id)), (self) =>
  select(NODES.id, NODES.parent).from(NODES).innerJoin(self).on(NODES.id.eq(self.parent)),
);
withCtes(ancestors).select(ancestors.id).from(ancestors).compile();

// A column list renames the columns by position.
const counter = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self).where(self.m.lt(5)), {
  columns: ["m"],
});

// Several recursive members, joined to the anchor in order.
const branches = recursiveCte("r", select(literal(1).as("n")), (self) => [
  select(add(self.n, 1).as("n")).from(self).where(self.n.lt(3)),
  select(add(self.n, 10).as("n")).from(self).where(self.n.lt(2)),
]);

// ORDER BY and LIMIT/OFFSET of the recursive query: here LIMIT alone ends the walk.
const firstFive = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.n, 1).as("n")).from(self), { orderBy: ["n"], limit: 5 });
```

- `cte(name, query, options?)` declares `name [(columns)] AS [[NOT] MATERIALIZED] (query)` over a select, compound or
  `values(...)` query of `pb-query/sql`. The result is a table-like source: its fields are the query's output keys (or
  the `columns` names, by position) with the query's value types and NULL-ability, and it goes in `from()` and joins like
  a derived table. `materialized: true` renders `AS MATERIALIZED`, `false` renders `AS NOT MATERIALIZED`.
- `recursiveCte(name, anchor, (self) => member, options?)` declares `name AS (anchor UNION ALL member)`; with
  `distinct: true` it joins them with `UNION`, which drops repeated rows, so a walk that revisits a row stops. Besides
  `distinct` it takes the `columns` and `materialized` options of `cte()`. `self` is the CTE as the member reads it, with
  the anchor's columns. The member's column types must fit the anchor's by position (a
  type error otherwise); at runtime it must reference the CTE and have the anchor's column count and scan kinds, or
  `PbQueryError` is thrown. SQLite's own limits on the recursive member still apply when the query runs.
- The `recursiveCte` callback may return a non-empty array of members instead of one: they follow the anchor in order,
  all joined with `UNION ALL` (or all with `UNION` under `distinct: true`), and each is checked like a single member;
  a failing one is named by its position in the `PbQueryError`. An empty array is a type error and throws.
- `orderBy`, `limit` and `offset` options render `ORDER BY ... LIMIT n [OFFSET m]` after the last member, which is
  SQLite's recursive query order and bound (a `LIMIT` alone stops a member without `WHERE`). `orderBy` takes the
  anchor's output keys, as a compound's `orderBy()` does, not the `columns` names; an unknown key throws. `limit` and
  `offset` take non-negative safe integers only (no expressions), else `PbQueryError`.
- `withCtes(...ctes)` (and `db.withCtes(...)` on `createDbx`) returns `select`, `selectDistinct` and `values` starters
  for a statement that starts with `WITH`, or `WITH RECURSIVE` when one CTE is recursive. A CTE body reads the CTEs before
  it in the list, a recursive one also itself. Two CTEs of one name are a type error and throw `PbQueryError`.
- A query that reads a CTE outside a `WITH` clause declaring it (or a CTE before the one it reads) throws `PbQueryError`
  when compiled or run. Subqueries and later compound members see the CTEs of the enclosing statement: a compound built
  from a `withCtes(...)` select starts with its `WITH`. A later member that has its own `WITH` is read as
  `SELECT * FROM (WITH ...)`.
- A CTE query that references a table of an enclosing query is a type error. A column list must name each column once
  and match the query's column count (a type error, and `PbQueryError` at runtime); a select with `star()` has no
  positional column types, so it takes no column list in the types. A CTE source cannot be renamed with `alias()`.

### Window functions, FILTER and aggregate options

```ts
import { count, fn, preceding, select, sum, unboundedPreceding, currentRow, windowSpec } from "pb-query/sql";

const byScore = windowSpec().partitionBy(SCORES.team).orderBy(SCORES.score.desc());
db.select(SCORES.player, fn.rank().over(byScore).as("rank"), sum(SCORES.score).over(windowSpec()).as("total")).from(SCORES).fetch();

// Frames and EXCLUDE; a named window read by over(name).
select(SCORES.player, sum(SCORES.score).over("w").as("running"))
  .from(SCORES)
  .window("w", windowSpec().orderBy(SCORES.score.asc()).groups(unboundedPreceding(), currentRow()).exclude("ties"));

// A window built on another: (team ORDER BY ...), as a named window or inline.
select(SCORES.player, sum(SCORES.score).over("running").as("running"), fn.rank().over(windowSpec("team").orderBy(SCORES.score.desc())).as("rank"))
  .from(SCORES)
  .window("team", windowSpec().partitionBy(SCORES.team))
  .window("running", windowSpec("team").orderBy(SCORES.score.asc()));

// FILTER, DISTINCT and ORDER BY inside aggregates.
select(SCORES.team, count().filter(SCORES.score.gt(4)).as("high"), count(SCORES.score, { distinct: true }).as("scores"))
  .from(SCORES)
  .groupBy(SCORES.team);
```

- `windowSpec()` builds `OVER (...)`: `partitionBy(...exprs)`, `orderBy(...sorts)` and one frame, `rows`, `range` or
  `groups(start, end?)`, from `unboundedPreceding()`, `preceding(n)`, `currentRow()`, `following(n)` and
  `unboundedFollowing()` (`n` is a non-negative integer written into the SQL), then `exclude("noOthers" | "currentRow" |
  "group" | "ties")`. `exclude()` without a frame throws `PbQueryError`; SQLite checks the rest of the frame rules (a
  RANGE offset needs exactly one ORDER BY term). Every step returns a new frozen spec.
- `count`, `sum`, `avg`, `min`, `max` and `countDistinct` return aggregates with `over(spec | name)` and
  `filter(condition)` (`FILTER (WHERE ...)`; a second filter is ANDed, and the filter goes before `over()`). `count`,
  `sum`, `avg`, `min` and `max` take a last `{ distinct?, orderBy? }` argument: `fn(DISTINCT x ORDER BY ...)`.
- `fn.rowNumber()`, `fn.rank()`, `fn.denseRank()`, `fn.percentRank()`, `fn.cumeDist()` and `fn.ntile(n)` are non-null
  numbers; `fn.lag(x, offset?, default?)`, `fn.lead(...)`, `fn.firstValue(x)`, `fn.lastValue(x)` and `fn.nthValue(x, n)`
  return `x`'s value or NULL. They have no methods but `over()`.
- `select(...).window(name, spec)` adds `WINDOW name AS (...)` for `over(name)` in that select; an `over(name)` without
  that window throws `PbQueryError` when compiled, also in a subquery, which sees only its own windows. `window()` is a
  `pb-query/sql` select method; `createDbx` selects take inline windows.
- `windowSpec(base)` builds a window on the base window `base`, rendered `(base ORDER BY ... frame)`, both in
  `window(name, spec)` and inline in `over(spec)`. The base partitions, so a based spec has no `partitionBy()` (a type
  error, and `PbQueryError` at runtime); `orderBy()`, frames and `exclude()` work as on `windowSpec()`. A base that is
  not a window of the same select throws `PbQueryError` when compiled, like `over(name)`. SQLite's own rules on what the
  base may already hold (for example no frame, and no ORDER BY when the new window orders) surface as SQLite errors when
  the query runs. Existing `windowSpec()` calls compile as before.
- A condition over a window expression is a type error in `where`, `having` and join `on` (the terminal check names
  `pbq.window: ...`), and a window expression in `groupBy` is a type error. `where`, `groupBy` and `having` also throw
  `PbQueryError` for one at runtime, outside their subqueries. A window expression wrapped in another expression (such as
  `add(...)`) is checked only at runtime.

### Operators, IS, LIKE, JSON, row values, simple CASE and the current time

```ts
import { bitAnd, caseOf, concat, currentTimestamp, is, jsonValue, like, mod, row, value } from "pb-query/sql";

select(ITEMS.id, mod(ITEMS.size, 3).as("m"), concat(ITEMS.ref, "-", ITEMS.size).as("label"), currentTimestamp().as("now"))
  .from(ITEMS)
  .where(is(ITEMS.parent, null).and(like(ITEMS.ref, "50!%%", { escape: "!" }), bitAnd(ITEMS.flags, 4).ne(0)));

// Row values compare position by position; a row IN list runs as IN (VALUES ...).
select(ITEMS.id).from(ITEMS).where(row(ITEMS.ref, ITEMS.size).in([row("a", 1), row("b", 2)]));

// Simple CASE, JSON extraction and a standalone bound value.
select(caseOf(ITEMS.size).when(1, "one").else("many").as("n"), jsonValue(ITEMS.doc, "$.name").as("name"), value(5).as("five")).from(ITEMS);
```

- `mod(a, b)` (`%`, NULL when `b` is zero), `bitAnd`, `bitOr`, `shiftLeft`, `shiftRight` and `bitNot(a)` take numbers;
  `concat(a, b, ...)` (`||`) takes text or numbers and is NULL when an operand is. Every composite operand renders in
  parentheses, so the SQL never depends on SQLite's operator precedence (where `&`, `|`, `<<` and `>>` share one level).
- `is(a, b)`, `isNot`, `isDistinctFrom` and `isNotDistinctFrom` are conditions where NULL equals NULL; `b` is a value or
  expression of `a`'s type, or `null`.
- `like(value, pattern, { escape? })` and `notLike(...)` bind the pattern unchanged (`%` and `_` are wildcards, ASCII
  letters match case-insensitively); an escape that is not one character throws `PbQueryError`. Field `.like()` and its
  automatic escaping stay as they are.
- `jsonPart(value, path)` (`->`) returns the element as JSON text and `jsonValue(value, path)` (`->>`) its SQL value;
  `path` is a JSON path string or an array index, bound as a parameter. Both are read as nullable text (NULL when the path
  selects nothing), so wrap `jsonValue` in `cast(..., "INTEGER")` or `cast(..., "REAL")` to read or compare a number.
- `row(a, b, ...)` takes two or more values or expressions and has only `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `in` and
  `notIn`. Rows of different arity, and a subquery with another column count, are type errors and throw `PbQueryError`;
  `in([])` is false and `notIn([])` is dropped, as for expression lists. A row is no select item.
- `caseOf(operand).when(value, result)...else(result)` renders `CASE operand WHEN ... END`; results share one kind as in
  `caseWhen`, and the expression is nullable until `else()`. A NULL operand matches no `when()` value.
- `value(x)` binds `x` on its own (`value(null)` renders `NULL`); `currentDate()`, `currentTime()` and
  `currentTimestamp()` render `CURRENT_DATE`, `CURRENT_TIME` and `CURRENT_TIMESTAMP` (UTC text, fixed within a statement).
- None of these positions takes a `param()` slot; a slot still fits the comparison, BETWEEN and IN operands of their
  results. `REGEXP` has no builder: PocketBase 0.40.6 registers no `regexp()` function, so SQLite rejects it.

### Scalar, math and miscellaneous functions

```ts
import { fn, select } from "pb-query/sql";

select(
  fn.concatWs(", ", ITEMS.ref, ITEMS.size).as("label"),
  fn.format("%05.1f", ITEMS.score).as("padded"),
  fn.iif(ITEMS.size.gt(10), "large", ITEMS.size.gt(3), "medium", "small").as("band"),
  fn.sqrt(ITEMS.score).as("root"),
  fn.typeof(ITEMS.doc).as("kind"),
)
  .from(ITEMS)
  .where(fn.instr(ITEMS.ref, "-").gt(0));
```

- Each function of the PocketBase 0.40.6 runtime list is an `fn` member named after its SQL name in camelCase
  (`concat_ws` is `fn.concatWs`, `if` is `fn.if`); each argument count is an overload of that member, and arguments are
  values (bound) or expressions. No member takes a function name, and there is no `load_extension()`: PocketBase refuses
  it with "not authorized".
- Results carry their type and NULL rule: NULL in, NULL out, unless the function decides otherwise. `concat`, `char`,
  `hex`, `quote`, `typeof`, `soundex` and `unistrQuote` are never NULL; `concatWs` is NULL only for a NULL separator;
  `acos`, `asin`, `acosh`, `atanh`, `ln`, `log`, `log10`, `log2`, `sqrt`, `pow`, `power`, `mod`, `unicode`, `unhex` and
  `sqliteCompileoptionGet` can be NULL for any input (outside their domain, on an empty string or malformed hex), and so
  can `format`/`printf`, which give NULL for a conversion SQLite does not know (such as `%j`).
- `fn.if(c1, v1, c2, v2, ..., else?)` and `fn.iif(...)` take conditions and values in turn; the values share one kind (a
  type error and `PbQueryError` otherwise), and the result is nullable without an else value. `fn.ifnull(a, b)`,
  `fn.max(a, b, ...)` and `fn.min(a, b, ...)` (the scalar forms, NULL when any value is) keep their values' type.
- `fn.glob(pattern, value)` and `fn.like(pattern, value, escape?)` follow SQL argument order and return booleans; the
  `glob()`/`like()` conditions stay the usual way to filter. `fn.likely(x)`, `fn.unlikely(x)` and
  `fn.likelihood(x, p)` return `x`; `p` is written into the SQL as a floating-point literal, since SQLite refuses a
  bound probability, and must be between 0.0 and 1.0.
- `fn.randomblob(n)`, `fn.zeroblob(n)` and `fn.unhex(...)` are BLOB results returned as `Uint8Array`. `fn.random()`
  and the 64-bit counters are read as JS numbers, rounded beyond 2^53. `fn.changes()`, `fn.totalChanges()` and
  `fn.lastInsertRowid()` report the connection the query runs on; run them inside `runInTransaction` to read the
  connection of your writes. `fn.sqliteOffset(column)` takes a stored column.
- The `match()` function form is not an `fn` member: it only works as an FTS5 constraint, which `match(table | column,
  query)` builds as the `MATCH` operator. The date-time, JSON and further aggregate functions follow below.

### Date-time, JSON and aggregate functions

```ts
import { fn, jsonValue, select, windowSpec } from "pb-query/sql";

select(
  fn.datetime(ITEMS.created, "+1 months", "start of month").as("billing"),
  fn.strftime("%Y-%m", ITEMS.created).as("month"),
  fn.jsonSet(ITEMS.doc, "$.seen", true).as("doc"),
  fn.jsonArrayLength(ITEMS.doc, "$.tags").as("tags"),
).from(ITEMS);

select(ITEMS.group, fn.stringAgg(ITEMS.ref, ", ", { orderBy: [ITEMS.ref.desc()] }).as("refs"), fn.total(ITEMS.size).as("size"))
  .from(ITEMS)
  .groupBy(ITEMS.group);
```

- `fn.date`, `fn.time`, `fn.datetime`, `fn.julianday` and `fn.unixepoch` take a time value (text or a number) and
  modifiers, all bound; without arguments they read the current time. Their results are nullable, since SQLite gives
  NULL for a value or modifier it cannot read. `fn.timediff(a, b)` and `fn.strftime(format, value, ...modifiers)` work
  the same way; `fn.currentDate()`, `fn.currentTime()` and `fn.currentTimestamp()` call the functions of those names.
  `unixepoch` is read as a number because the `subsec` modifier makes it a real.
- PocketBase 0.40.6 ships SQLite 3.53.4: the modifiers `end of month`, `end of year`, `end of day` and `weekday -N` and
  the `format()` conversions `%j`/`%J` come with SQLite 3.54.0 and give NULL here. `median` and the `percentile`
  functions are not compiled into the binary and have no builder.
- JSON text functions (`fn.json`, `jsonArray`, `jsonObject`, `jsonInsert`/`jsonReplace`/`jsonSet` with path and value
  pairs, `jsonArrayInsert`, `jsonRemove`, `jsonPatch`, `jsonExtract`, `jsonArrayLength`, `jsonErrorPosition`,
  `jsonPretty`, `jsonQuote`, `jsonType`, `jsonValid(json, flags?)`) return text; an odd pair list is a type error and
  throws `PbQueryError`, and `jsonValid` flags are 1 to 15. `jsonExtract` reads the selected SQL value as nullable text,
  so cast it to read a number. The `jsonb*` forms return JSONB as `Uint8Array` (NULL as `null`); JSON functions also
  take a JSONB value. `jsonPart`/`jsonValue` remain the `->`/`->>` operators.
- `fn.groupConcat(x, separator?, options?)`, `fn.stringAgg(x, separator, options?)`, `fn.total(x)`,
  `fn.jsonGroupArray(x)`, `fn.jsonGroupObject(key, value)` and their `jsonb` forms are aggregates: they take the
  `{ distinct?, orderBy? }` options (DISTINCT only with one argument), `filter()` and `over()`. `groupConcat` and
  `stringAgg` are NULL over no row; `total` is never NULL.

### Table-valued functions: json_each, json_tree and pragmas

```ts
import { jsonEach, jsonTree, pragmaTable, select, star } from "pb-query/sql";

const tag = jsonEach(DOCS.body, "$.tags").as("tag");
select(DOCS.id, tag.value).from(DOCS, tag).where(tag.type.eq("text"));

const node = jsonTree(DOCS.body).as("node");
select(DOCS.id, node.fullkey, node.atom).from(DOCS).leftJoin(node).on(node.type.eq("integer"));

const list = pragmaTable.tableList().as("list");
const column = pragmaTable.tableXinfo(list.name).as("column");
select(list.name, column.name.as("column"), column.type).from(list, column);
select(star()).from(pragmaTable.tableInfo("posts").as("info"));
```

- `jsonEach(json, path?)` and `jsonTree(json, path?)` render `json_each(...)`/`json_tree(...)`; `.as(alias)` makes them
  a source for `from()` and every join, also through `createDbx`. Their columns are `key`, `value`, `type`, `atom`,
  `id`, `parent`, `fullkey` and `path`, which `star()` returns, plus the hidden `json` and `root`, selectable by name.
  `key`, `value` and `atom` read as nullable text, like `fn.jsonExtract` (an array index reads as `"0"`), `type` as
  the `JsonType` names, `id` as a number and `parent` as a nullable number.
- `pragmaTable.<pragma>()` covers the table-valued pragmas of PocketBase 0.40.6 by their camelCase names
  (`pragmaTable.pageSize()` is `pragma_page_size()`), typed with the columns SQLite returns. The lookups take their
  table or index name: `tableInfo`, `tableXinfo`, `indexList`, `indexInfo`, `indexXinfo` and `foreignKeyList` need it,
  `foreignKeyCheck` and `tableList` take it optionally. Setting pragmas take no argument, since an argument would
  assign the setting; `pragma_optimize` has no builder, since reading it runs `ANALYZE`.
- An argument may read only sources to its left in the same `from()` list or join chain. One that reads a later
  source, the function itself or an enclosing query's table is a type error and throws `PbQueryError`: SQLite reads
  some of these orders as no row instead of failing. A subquery used as an argument is checked by its types only.
- `joinGroup()` does not take a table function, and `starOf()` does not cover one. `jsonRows()` keeps its API and SQL.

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

### INSERT forms, upsert, UPDATE FROM, WITH and RETURNING

```ts
import { add, cte, excluded, select } from "pb-query/sql";

const ex = excluded(STOCK);
db.insertInto(STOCK)
  .values([{ sku: "a", qty: 5 }, { sku: "b", qty: add(1, 2) }])
  .onConflict("sku")
  .doUpdate({ qty: add(STOCK.qty, ex.qty) })
  .where(STOCK.qty.lt(1000))
  .execute();

const moved = db.update(STOCK).from(INCOMING).set({ qty: INCOMING.qty }).where(INCOMING.sku.eq(STOCK.sku)).returning(STOCK.sku, STOCK.qty).fetch();
const gone = cte("gone", select(OLD.sku).from(OLD));
db.withCtes(gone).deleteFrom(STOCK).where(STOCK.sku.in(select(gone.sku).from(gone))).execute();
```

- `insertInto(T).defaultValues()` writes `DEFAULT VALUES`; `values()` cells take stored values (bound) or expressions
  of the column's type over no table. `insertOr("abort" | "fail" | "ignore" | "replace" | "rollback", T)` and
  `replaceInto(T)` start `INSERT OR <MODE>` and `REPLACE`.
- `onConflict(...columns)` adds `ON CONFLICT`: `.where(cond)` for the target, then `.doNothing()` or
  `.doUpdate(values)` (optionally `.where(cond)`), whose values may read `excluded(T).<column>`. Clauses repeat; only the
  last may omit its columns (a type error and `PbQueryError` otherwise). `.doUpdateRow(columns, row(...) | subquery)`
  starts DO UPDATE with a row-value assignment `(a, b) = (...)`, and `.setRow(columns, value)` after `doUpdate()` or
  `doUpdateRow()` adds one after the column assignments; both may read the target and `excluded(T)`, with arity and
  types checked like `update().setRow()` (`row()` takes two or more values, so one column takes a subquery). An aliased target is written `INSERT INTO t AS
  alias` so DO UPDATE can read it. `INSERT ... SELECT` with an upsert gets `WHERE 1 = 1` when the select has none, which
  SQLite needs to parse it.
- `update(T).from(...sources)` (before or after `set()`) adds `UPDATE ... FROM` with tables, derived tables and join
  groups, which SET and WHERE may read; `setRow(columns, row(...) | subquery)` assigns `(a, b) = (...)` with arity
  and types checked. `update` and `deleteFrom` take `.indexedBy(index)` and `.notIndexed()`; an aliased target renders
  `AS alias`. `updateOr("abort" | "fail" | "ignore" | "replace" | "rollback", T)` starts `UPDATE OR <MODE>` with the
  same steps as `update(T)`; the full-table and protected-table guards apply unchanged. `db.withCtes(...)` gains
  `insertInto`, `insertOr`, `replaceInto`, `update`, `updateOr` and `deleteFrom`.
- `returning(...items)` after any write (fields, aliased expressions, `star()` for `*`) returns a builder with
  `compile()` and `fetch()`, `fetchFirst()` and `fetchOne()`, which run the statement once through
  `newQuery(...).all()` and scan the rows like a select (BLOB columns as `Uint8Array`). fetchFirst/fetchOne do not
  limit the write: every matched row is written before `fetchOne()` throws for zero or several rows. Items may read
  only the target table, and aggregates and window functions are refused, by the types (aggregates carry an
  `Aggregated` mark that survives `.as()`) and at runtime. RETURNING columns render by the table name, since SQLite does not resolve the
  target's alias there. `execute()` still returns nothing, and SQL `RETURNING` is unrelated to the Record save
  option `returning`.
- Guards: an `update`/`delete` whose WHERE is empty or folds to always true (`notIn([])`, `in([]).not()`, a comparison
  of two constants such as `literal(1).eq(1)`) throws `UnsafeWriteError` unless `.allRows()` is called, `UPDATE ...
  FROM` included. The protected-table guard covers every INSERT form, upserts included, and `.allowProtectedTable()`
  stays the only opt-in.
- Each `execute()` or `fetch*()` runs exactly one statement on the app the `createDbx` was built from: no splitting at
  the 32766-parameter limit, no retry and no implicit BEGIN/COMMIT. A statement is atomic in SQLite (`INSERT OR FAIL`
  keeps the rows written before the failing one, as SQLite defines); several statements are atomic only inside your
  own `runInTransaction`.
- `UPDATE`/`DELETE ... ORDER BY/LIMIT` has no builder: PocketBase 0.40.6 builds SQLite without
  `ENABLE_UPDATE_DELETE_LIMIT`, so SQLite rejects it. `SET (a) = (excluded.a)` row values in DO UPDATE are not built
  either.

### Schema statements (DDL) and createSchemaSql (server only)

```ts
import { f, table } from "pb-query";
import { createSchemaSql } from "pb-query/jsvm";
import { createIndex, createTable, createTrigger, literal, raise } from "pb-query/sql";

const STOCK = table("stock", { id: f.number(), sku: f.text(), qty: f.number() });
const MOVES = table("stock_moves", { sku: f.text(), qty: f.number() });

const schema = createSchemaSql(e.app);
schema.execute(
  createTable("stock")
    .ifNotExists()
    .column("id", "INTEGER", { primaryKey: { autoincrement: true } })
    .column("sku", "TEXT", { notNull: true, unique: true, collate: "NOCASE" })
    .column("qty", "INTEGER", { default: 0, check: STOCK.qty.gte(literal(0)) })
    .strict()
    .allowSchemaChange(),
);
schema.execute(createIndex("stock_qty").on(STOCK, { column: "qty", order: "desc" }).where(STOCK.qty.gt(literal(0))).allowSchemaChange());
schema.execute(
  createTrigger("stock_log")
    .after("update")
    .on(STOCK)
    .of("qty")
    .when((rows) => rows.new.qty.ne(rows.old.qty))
    .begin((t) => [t.insertInto(MOVES).values({ sku: t.new.sku, qty: t.new.qty }), raise("abort", "negative").when(t.new.qty.lt(literal(0)))])
    .allowSchemaChange(),
);
```

- `createTable`, `alterTable` (`renameTo`, `renameColumn`, `addColumn`, `dropColumn`), `createIndex`, `createView`,
  `createTrigger`, `createVirtualTable` and `dropTable`/`dropIndex`/`dropView`/`dropTrigger` build statements with
  `temp()`, `ifNotExists()`/`ifExists()` and `schema(name)` where SQLite has them. Column options cover type names,
  PRIMARY KEY (order, conflict clause, AUTOINCREMENT), NOT NULL, NULL, UNIQUE, CHECK, DEFAULT (a literal, or
  `(expr)` over no column), `generated` (`expr`, or `{ as, stored: true }` for STORED), COLLATE (BINARY, NOCASE,
  RTRIM) and REFERENCES; an index column may be `{ expr }`. Table constraints add PRIMARY KEY, UNIQUE, CHECK and FOREIGN KEY with ON
  DELETE/UPDATE actions, MATCH and DEFERRABLE, plus `strict()` and `withoutRowid()`. `createTable(name).as(query)` is
  CREATE TABLE ... AS SELECT and may bind values. Every name passes the identifier check.
- SQLite stores CHECK, DEFAULT and generated expressions, index expressions and WHERE, view queries and trigger bodies
  as text, so they cannot bind values: write values there with `literal()`; a bound value throws `PbQueryError` when
  the step is built. These expressions read the table through a `table()` declaration of the same name, not an alias;
  generated and index expressions render their columns without the table name, as SQLite requires there.
- A trigger's `when()` and `begin()` receive the typed `new` row (INSERT, UPDATE) and `old` row (UPDATE, DELETE);
  `begin()` takes INSERT/UPDATE/DELETE from the writes it receives (`insertOr` and `updateOr` included; no alias, index
  hint, `from()` or RETURNING, the full-table and protected-table guards apply), `select(...)` queries and
  `raise(action, message?)`, rendered as `SELECT RAISE(...) [WHERE ...]`. `raise()` anywhere else throws `PbQueryError`.
- The `raise()` message is a string (written as a literal) or a text expression, such as
  `concat(literal("bad qty "), cast(t.new.qty, "TEXT"))`, which may read only the trigger's `new`/`old` rows (a type
  error otherwise) and renders with their qualifiers. Like any trigger body text it cannot bind values: a plain value in
  it throws `PbQueryError`, so write constants with `literal()`. A bare field is not an expression here; wrap it, for
  example in `concat()`.
- Statements only compile; `createSchemaSql(app).execute(statement)` runs one after `.allowSchemaChange()`. It refuses
  with `UnsafeWriteError`, before the statement runs, a target named with a leading `_` and one that `_collections`
  lists (case-insensitively), also when the target is an index or trigger on such a table: change collections through
  PocketBase. It runs one statement on `app.db()` and never opens or ends a transaction; TEMP objects belong to one
  connection, so create and use them inside `runInTransaction` with the `txApp`.
- `alterTable(name)` also takes `addCheck(condition, { name? })` (stored like any CHECK, so values are `literal()`),
  `dropConstraint(name)`, `setNotNull(column)` and `dropNotNull(column)`, under the same opt-in and target checks.

### Administrative and transaction-control statements (server only)

```ts
import { createSchemaSql } from "pb-query/jsvm";
import { analyze, explainQueryPlan, pragmaRead, pragmaSet, release, savepoint, select } from "pb-query/sql";

const schema = createSchemaSql(e.app);
schema.execute(analyze("stock").allowAdmin());
const plan = schema.fetch(explainQueryPlan(select(STOCK.sku).from(STOCK).where(STOCK.qty.gt(0))).allowAdmin()); // { id, parent, notused, detail }[]
const columns = schema.fetch(pragmaRead("table_info", "stock").allowAdmin()); // { cid, name, type, notnull, dflt_value, pk }[]

e.app.runInTransaction((txApp) => {
  const tx = createSchemaSql(txApp);
  tx.execute(savepoint("import").allowAdmin());
  tx.execute(pragmaSet("defer_foreign_keys", true).allowAdmin());
  tx.execute(release("import").allowAdmin());
});
```

- `attach(file, schema)`, `detach(schema)`, `vacuum({ schema?, into? })`, `analyze(name?)` and `reindex(name?)`
  (`.schema(name)` qualifies a table or index; `reindex("NOCASE")` and `reindex("EXPRESSIONS")` work too),
  `explain(statement)` and `explainQueryPlan(statement)` over a query, a statement of `pb-query/sql` or a write built
  by a callback, `(w) => w.update(T).set(...).where(...)` (no `update().from()`), `pragmaRead(name, arg?)` and
  `pragmaSet(name, value)`, `begin(mode?)`, `commit()`, `end()`, `rollback()`, `savepoint(name)`, `release(name)` and
  `rollbackTo(name)` build compile-only statements. File names and pragma values are written into the SQL text as
  literals; `{ keyword: "NORMAL" }` writes a bare pragma keyword.
- `pragmaRead` takes the runtime's readable pragmas: rows are typed like `pragmaTable` for the table-valued ones, and
  `mmap_size`, `wal_autocheckpoint`, `wal_checkpoint(mode?)`, `incremental_vacuum(pages?)`, `optimize`,
  `shrink_memory`, `lock_proxy_file` and `temp_store_directory` have their own rows. `pragmaSet` takes the runtime's
  settable pragmas except `writable_schema` and `schema_version`, whose assignment can corrupt the database.
- `createSchemaSql(app).execute()` runs a statement after `.allowAdmin()`; `fetch()` reads the rows of `explain`,
  `explainQueryPlan` and `pragmaRead`. Both refuse with `UnsafeWriteError`, before anything runs: a missing opt-in;
  BEGIN, COMMIT, END and ROLLBACK always, since PocketBase owns the transactions of its connections (use
  `runInTransaction` and savepoints inside it); SAVEPOINT, RELEASE, ROLLBACK TO, ATTACH, DETACH and pragma assignments
  when `app.isTransactional()` is false, since each pooled connection keeps its own state; an `analyze`/`reindex`
  target named with a leading `_` or that is a PocketBase collection. VACUUM, ANALYZE, REINDEX, EXPLAIN and pragma
  reads run on either app, and SQLite's own errors surface as they are: VACUUM fails inside a transaction, and so does
  `pragmaSet("synchronous", ...)`, so synchronous cannot be set through pb-query.

### FTS5, R*Tree, Geopoly, dbstat and sqlite_dbpage (server only)

```ts
import { f, table } from "pb-query";
import { createDbx, createSchemaSql } from "pb-query/jsvm";
import { bm25, createVirtualTable, fn, fts5, highlight, match, rtree, snippet } from "pb-query/sql";

const DOCS = table("docs", { title: f.text(), body: f.text() });
const schema = createSchemaSql(e.app);
schema.execute(createVirtualTable("docs").using(fts5(["title", "body"], { tokenize: "porter unicode61" })).allowSchemaChange());
schema.execute(
  createVirtualTable("zones")
    .using(rtree([{ name: "id", type: "INTEGER" }, { name: "minx", type: "REAL" }, { name: "maxx", type: "REAL" }, { name: "label", type: "TEXT", auxiliary: true }]))
    .allowSchemaChange(),
);

const hits = createDbx(e.app)
  .select(DOCS.title, highlight(DOCS, 1, "<b>", "</b>").as("body"), snippet(DOCS, -1, "<b>", "</b>", "...", 8).as("excerpt"))
  .from(DOCS)
  .where(match(DOCS, "alpha"))
  .orderBy(bm25(DOCS, 10, 1).asc())
  .fetch(); // { title: string; body: string | null; excerpt: string | null }[]
```

- Module specs for `createVirtualTable(name).using(spec)`: `fts5(columns, options?)` (`{ name, unindexed: true }`
  columns; `prefix`, `tokenize` with the unicode61, ascii, porter and trigram tokenizers, `content`/`contentRowid`,
  `contentlessDelete`, `contentlessUnindexed`, `columnsize`, `detail`, `tokendata`, `locale`), `fts5vocab(table, "row" |
  "col" | "instance")`, `rtree(columns, { integer? })` (a name, `{ name, type }` or `{ name, type?, auxiliary: true }`
  after the id and 1 to 5 coordinate pairs; `integer: true` is rtree_i32) and `geopoly(columns)`. Names pass the
  identifier check and types the column type-name rule; option values are literals. A virtual table is then read
  through a `table()` declaration of its columns (`_shape` for Geopoly).
- `bm25(table, ...weights)`, `highlight(table, column, open, close)` and `snippet(table, column, open, close, ellipsis,
  tokens)` take the FTS5 `table()` declaration (or an alias of it) and a column index. `match()` is unchanged.
- `fn` adds the module functions: `fts5`, `fts5SourceId`, `fts5Locale`, `fts5Insttoken`, `fts5GetLocale`,
  `geopolyArea`, `geopolyBbox`, `geopolyBlob`, `geopolyCcw`, `geopolyContainsPoint`, `geopolyDebug`, `geopolyJson`,
  `geopolyOverlap`, `geopolyRegular`, `geopolySvg`, `geopolyWithin`, `geopolyXform`, the aggregate `geopolyGroupBbox`,
  `rtreecheck`, `rtreedepth` and `rtreenode`. Polygon BLOBs and `fts5Locale` results return as `Uint8Array`; every
  Geopoly function gives NULL for a value that is not a polygon.
- `rtreeShadow(name)` gives the `<name>_node`, `<name>_rowid` and `<name>_parent` shadow tables as sources; `dbstat`
  (with its hidden `schema` and `aggregate` columns) and `sqliteDbpage` are sources of the eponymous tables, the
  latter read-only.
- Not covered: FTS5 commands and configuration (INSERTs into the hidden column), `table = 'query'`, `table('query')`,
  `ORDER BY rank`, FTS5 shadow tables and `dbstat('schema')`. No API loads extensions or registers functions or
  collations; the FTS3/FTS4 and other modules missing from the PocketBase binary are unavailable.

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

## Behavior changes after 0.6.0

Code written for 0.6.0 can behave differently in these cases. The [CHANGELOG](CHANGELOG.md) has the details.

1. **`undefined` in hook data leaves the stored value**, where 0.6.0 cleared the field. Pass `null` or the empty value to clear it.
2. **`update` and `delete` in hooks refuse wrong targets** before any call: plain and partial objects, unsaved Records, Records of another
   collection, views and SQL tables. `update` used to insert an unsaved Record.
3. **Optional single selects include `""`** in the read, create and update types, because that is what PocketBase stores for "no value". Results
   without a `select()` also have `collectionId` and `collectionName` in their types. Regenerate modules.
4. **A `Uint8Array` in a Record filter throws** `PbQueryError`. It is an SQL value only.
5. **`select()` in hooks no longer reads a password or the token key of an auth collection**: a type error and a `PbQueryError`. 0.6.0 allowed both.
   Use `getRaw()`, `tokenKey()` and `passwordHash()` of `createUnsafeRecords(app)`.
6. **`select()` refuses `path()` and `via()` fields.** PocketBase returned the relation's ID for them; use `expand(relation, { select })`.
7. **Hook data with modifiers sets shorter keys first** instead of in the order of the object, so a field is set before its modifiers.

## Limits

- **Types are not runtime validation.** The generated types describe the export you generated from. Responses,
  values omitted by API rules and schema drift are not validated at runtime; regenerate (and run `pb-query check`
  in CI) when the schema changes.
- SQL reads of an optional single `select` can return `""`, although the SQL row type does not list it. Record reads have it in their type.
- Unsupported behavior is a type error or a documented runtime error, never emulated: for example negating a
  `filter\`...\`` condition throws `PbQueryError`.
- Performance: [tests/perf/RESULTS.md](../../tests/perf/RESULTS.md) has the measured overhead of the JSVM adapters
  over hand-written dbx on PocketBase 0.40.6 (p50/p95 per query shape, the budget result of each, the paths that miss
  it and why); `npm run perf` in the repository reproduces it. Statement counts, SQL meaning and plans equal the
  hand-written queries for every measured shape.

- The calls added after 0.6.0 meet the same time budget in hooks. The SDK adapters add at most 3.6 microseconds to a call at p50 (`data-api-reviewed` in
  [tests/perf/RESULTS.md](../../tests/perf/RESULTS.md), one machine). Where a timed call that 0.6.0 already had is slower
  beyond the measurement noise, it takes at most 6.0 microseconds longer (5.1 % at most), saving an already loaded Record included. Memory was not measured.
- PocketBase data API coverage: [tests/data-api-coverage/REPORT.md](../../tests/data-api-coverage/REPORT.md) lists every filter construct, method,
  overload and option of PocketBase 0.40.6 and SDK 0.29.0 with its status, and names what is out of scope.
- SQLite coverage: [tests/sqlite-coverage/REPORT.md](../../tests/sqlite-coverage/REPORT.md) gives every SQLite grammar
  branch, function signature, module feature, pragma and collation of the official PocketBase 0.40.6 binaries its own ID
  and lists each ID's status per runtime. Full support is not claimed. Restricted IDs run only on their stated path (for
  example, savepoints only on a transaction app, and BEGIN/COMMIT never). Runtime-unavailable IDs (for example REGEXP,
  `median` and UPDATE/DELETE ORDER BY/LIMIT) fail on the official binary. Missing and unresolved IDs stay in the
  denominator. The linux binaries have no execution evidence.
  [tests/sqlite-coverage/README.md](../../tests/sqlite-coverage/README.md) discloses the IDs outside the required list
  and the checks that were not executed.
- The feature_006 performance comparisons (per-request context, package change, consumer porting and the FTS path)
  have no recorded measurement yet. [tests/perf/RESULTS.md](../../tests/perf/RESULTS.md) marks them as pending, and the
  consumer-porting comparison uses synthetic fixtures only.

### Not verified

- PocketBase versions other than 0.40.6 and SDK versions other than 0.29.0. With SDK 0.28.1 only the types of `createAuth` and runs of
  `authWithOAuth2` and `authRefresh` without a server were checked.
- OAuth2 with external providers other than Google. Sign-in and refresh with Google ran once by hand in Chrome on 2026-12-21, with the same results and
  requests as the SDK alone; the automated tests use a local OpenID Connect test provider.
- The SDK adapters in a browser, except `authWithOAuth2` and `authRefresh` in that Google run: the others ran in Node.js only.
- The two consumer projects this release was made for: their ports are not part of this repository's tests
  ([traceability](../../docs/consumer-compat-traceability.md)).

See the [repository README](../../README.md) for the verified versions and unverified environments.
