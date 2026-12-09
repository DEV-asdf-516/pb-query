# pb-eslint

ESLint plugin for [PocketBase](https://pocketbase.io) projects: JSVM (goja) runtime constraints and query safety
for the JS SDK, server hooks and dbx. It does not depend on `pb-query` or the PocketBase SDK.

## Install

```sh
npm install -D pb-eslint eslint
```

`eslint` 10 is a peer dependency. Rules work on plain JavaScript; with `@typescript-eslint/parser` and type
information some rules use types to accept more code (see the rule docs).

## Setup (flat config)

```js
// eslint.config.mjs
import pb from "pb-eslint";

export default [
  ...pb.configs.recommended, // safe for every file
  ...pb.configs.jsvm(["pb_hooks/**/*.js", "pb_migrations/**/*.js"]), // JSVM globals and rules for these files only
  ...pb.configs.migrations(["pb_migrations/**/*.js"]),
];
```

- The plugin default export is `{ meta, rules, configs }`; presets register it under the `pb` namespace, so rule
  IDs are `pb/<rule>`. To configure rules yourself, register it with `plugins: { pb }`.
- `configs.recommended` enables the three recommended rules below. They only report recognised PocketBase calls,
  so they apply to every file: Node or browser SDK code as well as JSVM code.
- `configs.jsvm(files)` gives the given files the JSVM globals (`$app`, `$dbx`, `routerAdd`, `onRecordCreate`,
  `__hooks`, ...), taken from the `types.d.ts` that PocketBase 0.40.6 generates, and enables the jsvm rules
  for those files only.
- `configs.migrations(files)` enables `migration-isolation` for the given files only.
- `configs.strict` adds the option-free opt-in rules to `recommended`; like it, it applies to every file.
  `layer-boundaries` is in no preset because it needs your layer definitions.
- The plugin encodes no project layout: paths, layers and allowlists only come from options.

## Rules

| Rule | Preset | What it reports |
| --- | --- | --- |
| [no-node-in-jsvm](docs/rules/no-node-in-jsvm.md) | jsvm | Node.js built-in modules and globals in JSVM code |
| [no-hook-outer-scope](docs/rules/no-hook-outer-scope.md) | jsvm | Hook/route/cron handlers referencing bindings declared outside the handler (`require` inside the handler is fine) |
| [no-unsafe-query-interpolation](docs/rules/no-unsafe-query-interpolation.md) | recommended | Non-constant values spliced into filter or SQL text instead of bound parameters |
| [no-filter-in-sql](docs/rules/no-filter-in-sql.md) | recommended | PocketBase filter expressions or `pb.filter()` results passed as SQL |
| [no-global-app-in-transaction](docs/rules/no-global-app-in-transaction.md) | recommended | `$app` or the outer app used inside `runInTransaction` instead of the transaction app |
| [migration-isolation](docs/rules/migration-isolation.md) | migrations | `import`/`require` in the files it is enabled for, except allowed specifiers |
| [prefer-typed-fields](docs/rules/prefer-typed-fields.md) | strict | String-literal collection and table names in SDK, JSVM and dbx calls |
| [prefer-query-builder](docs/rules/prefer-query-builder.md) | strict | Raw `newQuery()` SQL the dbx builder could express (UNION, WITH, MATCH, PRAGMA, EXPLAIN allowed by default) |
| [no-query-in-loop](docs/rules/no-query-in-loop.md) | strict | Reads inside loops and array iteration callbacks; writes only with `includeWrites` |
| [no-unbounded-query](docs/rules/no-unbounded-query.md) | strict | `getFullList()` without a filter, `findRecordsByFilter` with limit `0` or less, dbx selects ending in `all()` without a positive `limit()` |
| [no-unsafe-bulk-write](docs/rules/no-unsafe-bulk-write.md) | strict | dbx/raw `UPDATE`/`DELETE` with an empty, missing or non-constant condition |
| [layer-boundaries](docs/rules/layer-boundaries.md) | none | Imports between your configured layers and database access outside allowed layers |

Behavior choices: `save()` in a loop is not reported by default (record saves run validation and hooks), using SQL
functions is never a violation by itself, and no rule suggests replacing record saves with bulk SQL.

## How calls are recognised

Rules look at real PocketBase API use, not method names. Calls named `where`, `select`, `save` or `exp` on other
objects are not reported.

- JSVM globals are resolved through scope analysis: a parameter or variable named `$app` is not the global.
- SDK clients are tracked from `import`/`require` of `pocketbase` and instances created from it, through aliases,
  destructuring and `const` bindings in the same file.
- App receivers are `$app`, `e.app` in hook/route/cron handlers, `migrate((app) => ...)` and `runInTransaction`
  callback parameters; dbx builders are tracked from `app.db()` and `app.recordQuery()`.

## Limits

- Tracking is syntactic and file-local. Values passed through other functions, mutable variables or other modules
  are not followed; the analysis is not complete data-flow analysis.
- Without type information non-constant values in query text are reported, never assumed safe. With
  `@typescript-eslint/parser` and a TypeScript program, values typed as number literal unions pass
  `no-unsafe-query-interpolation`; string-typed values, string literal unions included, never do.
- Rules perform no I/O (no database, network, file writes, code generation or builds) and offer no autofixes.
- Rules do not duplicate ESLint/TypeScript core rules, Prettier, or naming and style conventions.

Verified with ESLint 10.16.0 and typescript-eslint 8.75.0; see the [repository README](../../README.md) for all
verified versions.
