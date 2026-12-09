# pb/no-unsafe-query-interpolation

Disallows building PocketBase filter or SQL text from non-constant values.

Values spliced into filter or SQL strings can change the meaning of the query. Bind them instead:
`pb.filter("title = {:title}", { title })`, `findRecordsByFilter(collection, "title = {:t}", sort, limit, offset, { t })`,
`$dbx.exp("score > {:s}", { s })`, `newQuery(sql).bind(params)`, or use the pb-query builders.

Checked arguments:

- SDK (from `import`/`require` of `pocketbase`): `pb.filter(raw)`, `collection(x).getList(page, perPage, { filter })`,
  `getFullList({ filter })`, `getFirstListItem(filter, { filter })`.
- JSVM app (`$app`, `e.app` in handlers, migrate and transaction app parameters): `findRecordsByFilter` and
  `findFirstRecordByFilter` filter arguments.
- `$dbx.exp(sql)` and dbx builders from `app.db()` and `app.recordQuery()`: `newQuery`, `where`, `andWhere`,
  `orWhere`, `having` text.

A template literal with expressions or a `+` concatenation in one of those positions is reported for each operand
that is not a literal, also when the text is first stored in a `const` (``const q = `id = '${id}'` `` and then `q`
is passed). With type information (typescript-eslint parser services), operands whose type is a number literal
union are accepted. String-typed operands are always reported, string literal unions included: a fixed set of
strings can still change the statement (`"1 OR 1=1"`, or a column name that turns `id = ${id}` into `id = id`).
Bind values as parameters, and build sort directions, column names and other structural parts with the dbx or
pb-query builders. Without type information non-literal operands are always reported: the rule never assumes a
value is safe.

## Options

None.

## Examples

Incorrect:

```js
$app.findRecordsByFilter("posts", `title = '${title}'`);
pb.collection("posts").getList(1, 20, { filter: "author = '" + id + "'" });
```

Correct:

```js
$app.findRecordsByFilter("posts", "title = {:title}", "", 20, 0, { title });
pb.collection("posts").getList(1, 20, { filter: pb.filter("author = {:id}", { id }) });
```

## Limits

Receivers are tracked within the file through imports, `require`, `new`, const aliases, destructuring of the
default export, handler event parameters and transaction parameters. Clients passed in as function parameters,
stored in mutable variables or imported from other modules are not recognised. Calls with the same method names on
other objects (`where`, `select`, `exp`, ...) are never reported.
