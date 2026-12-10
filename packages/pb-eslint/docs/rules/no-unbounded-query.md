# pb/no-unbounded-query

Disallows PocketBase reads that load a whole collection or table without a filter or limit.

Reported:

- JS SDK `getFullList()` whose options are known to have no `filter` (no arguments, or literal arguments and
  object literals without `filter`);
- JSVM `findRecordsByFilter(collection, filter, sort, 0, ...)` with a literal limit of `0` or a negative literal, which means no limit;
- dbx select chains started from `app.db().select(...)` that end in `all()` or `rows()` when no `limit()` call precedes it or
  the last one is `limit(-1)` (any negative literal), which means no limit in dbx. A `where()` does not count: how
  many rows a condition matches cannot be known statically, so a select is bounded only by `limit()`.

- pb-query `createDbx(app, dbx).select(...)...fetch()` (or `selectDistinct`) with no `limit()` on the chain. pb-query
  builders are immutable, so only `limit()` calls on the chain itself count; `fetchFirst()` and `fetchOne()` cap
  the rows themselves and are not reported.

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

Options held in variables or built with spreads are not judged. A filter that matches every row still counts as a
filter. dbx chains are followed through `const` bindings. dbx builders mutate in place and `limit()` replaces the
previous value, so the `limit()` calls on the chain, on the `const` builders it goes through, on any chain started
from those builders and on their `const` aliases (`const alias = q`, `const r = q.where(...)`) are ordered by source
position, and the last one before `all()` or `rows()` decides: `q.limit(10); alias.limit(-1); q.all(rows)` is reported.
Source order stands in for execution order, so limits set in branches or other functions are not evaluated
precisely. Raw `newQuery()` SQL and `recordQuery()` chains are not checked.
