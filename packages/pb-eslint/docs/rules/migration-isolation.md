# pb/migration-isolation

Keeps migrations self-contained by disallowing `import`, `export ... from`, `import()` and `require()` in the files
the rule is enabled for.

A migration must do the same thing every time it runs. When it loads helpers from other modules, later edits to
those modules silently change what an already-applied migration would do on a fresh database.

This rule is opt-in and enabled by `configs.migrations(files)` for the given files only. It reports every module
load in every file it applies to, including files that are not migrations, so when you enable it yourself scope it
to migration files, for example:

```js
{ files: ["pb_migrations/**/*.js"], rules: { "pb/migration-isolation": "error" } }
```

With `configs.strict` the presets do not conflict: `prefer-typed-fields` does not report string collection names
inside `migrate()` callbacks, so a migration can keep literal names without importing schema objects, and this rule
still reports any import.

## Options

```ts
{ allow?: string[] } // default { allow: [] }
```

- `allow`: module specifiers that may still be loaded, compared exactly against the specifier text.

## Examples

Incorrect:

```js
const lib = require(`${__hooks}/lib.js`);
migrate((app) => lib.createNotes(app));
```

Correct:

```js
migrate((app) => {
  const collection = new Collection({ name: "notes", type: "base" });
  app.save(collection);
});
```

## Limits

Only static specifiers can match `allow`; `require()` or `import()` with a computed specifier is always reported.
TypeScript type-only imports and exports are not reported because they are erased. A locally declared `require` is
not the module loader and is not reported.
