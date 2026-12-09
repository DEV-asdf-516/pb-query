# pb/no-filter-in-sql

Disallows passing PocketBase filter expressions to dbx or SQL.

PocketBase filter syntax (`@request.auth.id`, `?=`, `:each`, `:length`, `&&`, ...) and the output of `pb.filter()`
are not SQL. Passing them to `$dbx.exp`, `newQuery` or dbx `where`/`andWhere`/`orWhere`/`having` produces broken
or unintended SQL.

## Options

None.

## Examples

Incorrect:

```js
$dbx.exp(pb.filter("title ~ {:t}", { t }));
$dbx.exp("author = @request.auth.id");
```

Correct:

```js
$dbx.exp("title LIKE {:t}", { t: `%${t}%` });
```

## Limits

Values are recognised when they are a `pb.filter()` call on a recognised SDK client, a string or template literal
containing filter-only syntax, or a `const` binding of either within the same function. Values passed through
other functions, mutable variables or other modules are not followed.
