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
  `orWhere`, `having` text, and every argument of `select`, `andSelect`, `orderBy`, `andOrderBy`, `groupBy` and
  `andGroupBy` (identifier sinks).

A template literal with expressions or a `+` concatenation in one of those positions is reported for each operand
that is not a literal, also when the text is first stored in a `const` (``const q = `id = '${id}'` `` and then `q`
is passed). With type information (typescript-eslint parser services), operands whose type is a number literal
union are accepted. String-typed operands are always reported, string literal unions included: a fixed set of
strings can still change the statement (`"1 OR 1=1"`, or a column name that turns `id = ${id}` into `id = id`).
Bind values as parameters, and build sort directions, column names and other structural parts with the dbx or
pb-query builders.

Identifier sinks name columns and expressions, which cannot be bound. There an interpolated part is also accepted
when it is proven to be a validated identifier (`^[A-Za-z_][A-Za-z0-9_]*$`, optionally `table.column` with both
parts validated): a `const` initialised with such a string literal, or, with type information, a string literal type
or a union of such literals (this covers `nameOf()` results of pb-query). A `const` holding anything else
(`"lower(title)"`), a parameter, a call result or a `string` is reported, also when it is passed bare
(`orderBy(sort)`, `select(makeColumn())`): every argument of the six identifier sinks is judged, literals pass. No value is exempt by its name alone, and
in the other sinks such constants are reported as before. Without type information non-literal operands are always reported: the rule never assumes a
value is safe.

## Options

None.

## Examples

Incorrect:

```js
$app.findRecordsByFilter("posts", `title = '${title}'`);
pb.collection("posts").getList(1, 20, { filter: "author = '" + id + "'" });
$app.db().select("id").from("posts").orderBy(`${sortColumn} DESC`).all(rows); // sortColumn from the request
```

Correct:

```js
$app.findRecordsByFilter("posts", "title = {:title}", "", 20, 0, { title });
pb.collection("posts").getList(1, 20, { filter: pb.filter("author = {:id}", { id }) });
const SORT = "created";
$app.db().select("id").from("posts").orderBy(`${SORT} DESC`).limit(20).all(rows);
```

## Limits

Receivers are tracked within the file through imports, `require`, `new`, const aliases, destructuring of the
default export, handler event parameters, transaction parameters and function parameters recognised through the
`pb-eslint` settings or pb-query types (see the README). Clients stored in mutable variables or imported from other
modules are not recognised. Calls with the same method names on
other objects (`where`, `select`, `exp`, ...) are never reported.
