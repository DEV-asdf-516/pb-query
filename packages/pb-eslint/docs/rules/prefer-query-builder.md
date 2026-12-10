# pb/prefer-query-builder

Prefers the dbx query builder (or a typed query builder such as pb-query) over raw SQL passed to `newQuery()`.

Builder queries keep identifier quoting and value binding separate and are easier to review than SQL strings. Some
statements cannot be expressed with the builder, so raw SQL that matches an allowed pattern is not reported.

This rule only looks at `newQuery()` calls on dbx builders obtained from `app.db()`, where the app is any app
receiver the rules share (including function parameters recognised through the `pb-eslint` settings or pb-query
types, see the README) or a parameter recognised as an `app.db()` receiver; using SQL functions such as
`lower()` or `count()` inside builder calls is never reported.

## Options

```ts
{ allowPatterns?: string[] }
```

- `allowPatterns`: regular expressions (case-insensitive) tested against the SQL text. A match means the raw SQL
  is allowed. The default allows compound selects and statements the builder cannot express:
  `\bUNION\b`, `^\s*WITH\b`, `\bMATCH\b`, `^\s*PRAGMA\b` and `^\s*EXPLAIN\b`. A configured list replaces the
  default list.

## Examples

Incorrect:

```js
$app.db().newQuery("SELECT id, lower(title) FROM posts").all(rows);
```

Correct:

```js
$app.db().select("id", "lower(title) AS t").from(POSTS).all(rows);
$app.db().newQuery("SELECT rowid FROM posts_fts WHERE posts_fts MATCH {:q}").bind({ q }).all(rows);
```

## Limits

The SQL text is read from string literals and the constant parts of template literals. SQL held in variables
cannot be matched against `allowPatterns` and is reported. `newQuery` on receivers that are not recognised dbx
builders is not reported.
