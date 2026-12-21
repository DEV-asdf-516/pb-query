# pb/no-unbounded-query

Disallows PocketBase reads that load a whole collection or table without a filter or limit.

Reported:

- JS SDK `getFullList()` whose options are known to have no `filter` (no arguments, or literal arguments and
  object literals without `filter`);
- JSVM `findRecordsByFilter(collection, filter, sort, 0, ...)` with a literal limit of `0` or a negative literal, which means no limit;
- dbx select chains started from `app.db().select(...)` that end in `all()` or `rows()` when no `limit()` call precedes it or
  the last one is `limit(-1)` (any negative literal), which means no limit in dbx. A `where()` does not count: how
  many rows a condition matches cannot be known statically, so a select is bounded only by `limit()`.

- pb-query `createDbx(app).select(...)...fetch()` (or `selectDistinct`) whose final result has no bound
  (`pbQuerySelectWithoutLimit`). pb-query builders are immutable, so only `limit()` calls on the chain itself count, and
  a discarded `a.limit(5); a.fetch()` does not. The last `limit()` before a compound step bounds the final result;
  without one, a compound (`union`, `unionAll`, `intersect`, `except`) is bounded only when every member is:
  `a.limit(5).unionAll(b).fetch()` is reported, `a.unionAll(b).limit(5).fetch()` and
  `a.limit(5).unionAll(b.limit(5)).fetch()` are not. `limit(0)` is a bound (SQL `LIMIT 0`), and a non-literal count is
  taken as one. A filter or an `offset()` alone is not a bound. `fetchFirst()` and `fetchOne()` cap the rows themselves
  and are not reported; nor are `RETURNING` fetches of writes.
- `limit()` with a negative literal on a pb-query select or `createRecordSql` query (`invalidLimit`): pb-query rejects it
  before running the query, so it is reported as an invalid argument instead of as a missing limit.
- pb-query record adapters (`recordsWithoutLimit`): `fetchAll()` and `fetchPage(page, 0)` or a negative literal page size
  of `createRecords` from `pb-query/jsvm` (also `ctx.records`) and `pb-query/sdk`, and `createRecordSql(app, dbx)...fetch()`
  without a bounding `limit()` (an `offset()` alone included). The JSVM adapter passes limit `0` to
  `findRecordsByFilter` for these, which reads every matching record. Also `findAll()` of the JSVM adapter, with or without
  conditions, its `findByFilter()` whose options are known to have no `limit`, the `findAll...ByCollection()` methods of
  `createAuthRecords`, and `fetchAll()` and `fetchPage(page, 0)` of `createCollections` from `pb-query/sdk`.

Not reported: single-aggregate selects and primary-key or unique-key conditions are not exempt, because their bound is
not proven by the analysis (grouping, joins and compounds change it); add `limit()` or use `fetchFirst()`/`fetchOne()`.

## Intended full reads

An export, an admin task or a migration that must read every row states it on the line, with the reason after `--`:

```js
// eslint-disable-next-line pb/no-unbounded-query -- nightly export reads every post
const all = records.from(POSTS).fetchAll();
```

The comment covers only the next line. Do not turn the rule off for a file, and do not take a filter as a reason.

## Options

None.

## Examples

Incorrect:

```js
pb.collection(POSTS).getFullList();
$app.findRecordsByFilter(POSTS, "published = true", "", 0, 0);
$app.db().select("id").from(POSTS).all(rows);
```

Correct:

```js
pb.collection(POSTS).getFullList({ filter: pb.filter("author = {:a}", { a }) });
$app.db().select("id").from(POSTS).limit(50).all(rows);
```

## Limits

pb-query builders are followed through `const` bindings; a builder chosen by a condition (`retry ? a.limit(5) : a`), a
`let` binding, a parameter or a helper's result is not followed and not judged. Options held in variables or built with spreads are not judged. A filter that matches every row still counts as a
filter. dbx chains are followed through `const` bindings. dbx builders mutate in place and `limit()` replaces the
previous value, so the `limit()` calls on the chain, on the `const` builders it goes through, on any chain started
from those builders and on their `const` aliases (`const alias = q`, `const r = q.where(...)`) are ordered by source
position, and the last one before `all()` or `rows()` decides: `q.limit(10); alias.limit(-1); q.all(rows)` is reported.
Source order stands in for execution order. A `limit()` in a branch, loop body or callback does not bound the
execution (`if (x) q.limit(10); q.all(rows)` is reported), and a non-bounding one there after the last sure bound
(`q.limit(10); flag && q.limit(-1); q.all(rows)`) is reported too. A limit set in another function is not seen. Raw `newQuery()` SQL and `recordQuery()` chains are not checked.
