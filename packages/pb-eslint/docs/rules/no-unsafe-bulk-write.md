# pb/no-unsafe-bulk-write

Disallows dbx and raw SQL `UPDATE`/`DELETE` statements whose condition does not restrict the affected rows.

Reported:

- `app.db().update(table, cols, where)` and `app.db().delete(table, where)` where the condition is missing,
  `null`/`undefined`, an empty object, `$dbx.hashExp({})`, or `$dbx.exp("")` (`emptyCondition`);
- the same calls where the condition is `$dbx.exp(text)` with non-constant text (`dynamicCondition`), since which
  rows it affects cannot be checked and the text may carry interpolated values. Write a constant `$dbx.exp` text
  with bound `{:params}`, or use a pb-query `update`/`deleteFrom` builder, whose conditions are bound and whose empty
  condition is refused before execution;
- `app.db().newQuery(...)` with literal `UPDATE` or `DELETE` SQL that has no `WHERE` clause (`missingWhere`).
  Comments and quoted strings or identifiers are ignored when looking for the statement and `WHERE`, so
  `DELETE FROM posts /* WHERE id = 1 */` is reported. Each `;`-separated statement is checked, including an
  `UPDATE`/`DELETE` that follows a `WITH` clause, and only a `WHERE` at the statement's own level counts: a `WHERE`
  inside parentheses (a subquery or CTE) does not restrict the outer statement, so
  `UPDATE posts SET score = (SELECT MAX(score) FROM posts WHERE score > 1)` is reported.

This rule never asks to replace Record saves with bulk SQL: `app.save()`/`app.delete()` run PocketBase validation,
hooks and rules, which SQL writes bypass.

## Options

None.

## Examples

Incorrect:

```js
$app.db().delete(POSTS).execute();
$app.db().update(POSTS, { score: 0 }, $dbx.hashExp({})).execute();
$app.db().newQuery("DELETE FROM posts").execute();
```

Correct:

```js
$app.db().delete(POSTS, $dbx.exp("created < {:before}", { before })).execute();
```

Receivers are the app receivers shared by all rules: `$app`, `e.app` in handlers, migrate and transaction
parameters, and function parameters recognised through the `pb-eslint` settings or pb-query types (see the README).

## Limits

Conditions are followed through `const` bindings only; conditions returned from other functions are not judged.
A constant condition that still matches every row (for example `1 = 1`) is not reported. SQL held in variables is
not checked for `WHERE`.
