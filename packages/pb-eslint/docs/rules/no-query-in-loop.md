# pb/no-query-in-loop

Disallows PocketBase reads inside loops and array iteration callbacks, and optionally writes.

One query per iteration multiplies round trips (SDK) or statements (JSVM). Fetching the rows once before the loop,
for example with an any-of filter, an `IN` condition or a join, is usually cheaper.

Reported reads:

- JS SDK `getList`, `getFullList`, `getOne`, `getFirstListItem`;
- JSVM app `find*` methods;
- dbx executions `all`, `one`, `row`, `rows`, `column` and `model` on chains started from `app.db()` or `app.recordQuery()`,
  including builders bound to a `const` before the loop. Building a query (`select`, `newQuery`, `recordQuery`)
  is not a read; running it is;
- pb-query adapter terminals `fetch`, `fetchFirst`, `fetchOne`, `fetchAll`, `fetchPage` and `getOne` on adapters
  created by `createDbx`, `createRecords` or `createRecordSql` from `pb-query/jsvm` and `createRecords` from
  `pb-query/sdk`;
- the other reads of `pb-query/jsvm`: the finders, `count`, `canAccess` and `expand(collection, records, relations)` of
  `createRecords`, the `find*` methods of `createAuthRecords`, and `get` and `rules` of `createCollections`;
- the other requests of `pb-query/sdk` that read: `getFirstListItem` of `createRecords`, `listAuthMethods` and
  `listExternalAuths` of `createAuth`, `token` of `createFiles`, `subscribe` of `createRealtime`, and every method of
  `createCollections`;
- `send()` of a `createBatch` batch (`sendInLoop`): queue the items in the loop and send once after it. Queueing
  (`create`, `update`, `upsert`, `delete`) is not reported. A batch held in a `let` binding is followed when every value of
  the binding is a batch.

Building a query, `build` and `load` of a Record, file URLs and the in-memory members of `createUnsafeRecords` run nothing
and are not reported; neither is `validate`.

Apps are the receivers shared by all rules, including function parameters recognised through the `pb-eslint`
settings or pb-query types (see the README).

A call is in a loop when it runs per iteration of a `for`, `for...in`, `for...of`, `while` or `do...while` in the
same function, or inside a callback passed to `forEach`, `map`, `flatMap`, `filter`, `reduce`, `reduceRight`,
`some`, `every`, `find`, `findIndex`, `findLast` or `findLastIndex`. The iterable of `for...of`/`for...in` and the
init clause of `for` run once and are not reported.

## Options

```ts
{ includeWrites?: boolean } // default { includeWrites: false }
```

- `includeWrites`: also report writes in loops: JS SDK `create`/`update`/`delete`, JSVM app `save*`/`delete*`,
  dbx `execute`, pb-query `createDbx` `execute()` and pb-query Record adapter `create`/`update`/`delete`
  (`createDbx`'s `insertInto`/`update`/`deleteFrom` only start a builder), `save`, `deleteWithResult`, `saveNoValidate`
  and `truncate`, the `delete*` methods of `createAuthRecords`, the sign-in, request, confirm and other changing methods of
  `createAuth`, and `unsubscribe` of `createRealtime`. Off by default: saving records one by one runs PocketBase
  validation and hooks for each record and is often the correct choice.

## Examples

Incorrect:

```js
for (const id of ids) {
  const post = $app.findRecordById(POSTS, id);
}
```

Correct:

```js
const posts = $app.findRecordsByFilter(POSTS, "author = {:author}", "", 100, 0, { author });
for (const record of records) $app.save(record); // not reported by default
```

## Limits

Only direct calls are checked: a query hidden in a helper function called from the loop is not reported. Functions created inside a loop body but not run by it
(for example pushed into a list) are not reported.
