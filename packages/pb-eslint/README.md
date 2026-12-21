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
  ...pb.configs.strict, // optional: the option-free opt-in rules, also for every file
  ...pb.configs.jsvm(["pb_hooks/**/*.js", "pb_migrations/**/*.js"]), // JSVM globals and rules for these files only
  ...pb.configs.migrations(["pb_migrations/**/*.js"]),
];
```

- The plugin default export is `{ meta, rules, configs }`; presets register it under the `pb` namespace, so rule
  IDs are `pb/<rule>`. To configure rules yourself, register it with `plugins: { pb }`. `meta.version` equals the
  package version.
- `configs.recommended` enables the three recommended rules below. They only report recognised PocketBase calls,
  so they apply to every file: Node or browser SDK code as well as JSVM code.
- `configs.jsvm(files, options?)` gives the given files the JSVM globals and enables the jsvm rules for those files
  only. The globals are every top-level `declare` name of the `types.d.ts` that PocketBase 0.40.6 generates
  (`$app`, `$dbx`, `routerAdd`, every `on*` hook such as `onRecordAuthWithOAuth2Request`, `__hooks`, ...) plus
  `require` and `console`: the JSVM runtime provides both, but `types.d.ts` does not declare them. An integration
  test starts PocketBase 0.40.6 and compares the list with the generated file.
- `configs.migrations(files, options?)` enables `migration-isolation` for the given files only.
- Both set `languageOptions.sourceType` to `"script"` for their files, because PocketBase loads hooks and migrations
  as scripts. Pass `{ sourceType: "module" }` for sources that use `import` and are bundled before PocketBase loads
  them. Keep TypeScript library code (for example `src/**/*.ts` bundled into `pb_hooks/lib`) in its own config
  entries with its own parser settings: give the presets only the files PocketBase loads, so they force no parser
  setting on that code.
- `configs.strict` adds the option-free opt-in rules to `recommended`; like it, it applies to every file.
  `layer-boundaries` is in no preset because it needs your layer definitions. With `transactionControl`, a service
  layer may start transactions while queries still run only in the `dbAccess` layers:

  ```js
  {
    rules: {
      "pb/layer-boundaries": ["error", {
        layers: [{ name: "service", files: ["src/service/**"] }, { name: "repository", files: ["src/repository/**"] }],
        allow: [{ from: "service", to: ["repository"] }],
        dbAccess: ["repository"], // runs queries and Record writes
        transactionControl: ["service"], // starts runInTransaction and passes txApp on
      }],
    },
  }
  ```
- strict, jsvm and migrations together: inside a function passed to the global `migrate()` (up or down),
  `prefer-typed-fields` does not report string collection names, because `migration-isolation` forbids importing
  the schema objects that would replace them. Migration isolation still holds (an import or `require` in a migration
  is reported), and outside `migrate()` callbacks `prefer-typed-fields` reports as before.
- The plugin encodes no project layout: paths, layers, receivers and allowlists only come from options and settings.

## Rules

| Rule | Preset | What it reports |
| --- | --- | --- |
| [no-node-in-jsvm](docs/rules/no-node-in-jsvm.md) | jsvm | Node.js built-in modules and globals in JSVM code |
| [no-hook-outer-scope](docs/rules/no-hook-outer-scope.md) | jsvm | Hook/route/cron handlers referencing bindings declared outside the handler (`require` inside the handler is fine) |
| [no-unsafe-query-interpolation](docs/rules/no-unsafe-query-interpolation.md) | recommended | Non-constant values spliced into filter or SQL text instead of bound parameters |
| [no-filter-in-sql](docs/rules/no-filter-in-sql.md) | recommended | PocketBase filter expressions or `pb.filter()` results passed as SQL |
| [no-global-app-in-transaction](docs/rules/no-global-app-in-transaction.md) | recommended | `$app`, the outer app or a pb-query adapter of it used inside `runInTransaction` instead of the transaction app |
| [migration-isolation](docs/rules/migration-isolation.md) | migrations | `import`/`require` in the files it is enabled for, except allowed specifiers |
| [prefer-typed-fields](docs/rules/prefer-typed-fields.md) | strict | String-literal collection and table names in SDK, JSVM and dbx calls |
| [prefer-query-builder](docs/rules/prefer-query-builder.md) | strict | Raw `newQuery()` SQL the dbx builder could express (UNION, WITH, MATCH, PRAGMA, EXPLAIN allowed by default) |
| [no-query-in-loop](docs/rules/no-query-in-loop.md) | strict | Reads and batch `send()` inside loops and array iteration callbacks; writes only with `includeWrites` |
| [no-unbounded-query](docs/rules/no-unbounded-query.md) | strict | `getFullList()` without a filter, `findRecordsByFilter` with limit `0` or less, dbx selects ending in `all()` without a positive `limit()`, pb-query selects without a final bound, negative pb-query `limit()`, record adapters' `fetchAll()`, `fetchPage(p, 0)`, `findAll()`, `findByFilter()` without a `limit` and `createRecordSql` `fetch()` without `limit()` |
| [no-unsafe-bulk-write](docs/rules/no-unsafe-bulk-write.md) | strict | dbx/raw `UPDATE`/`DELETE` with an empty, missing or non-constant condition |
| [layer-boundaries](docs/rules/layer-boundaries.md) | none | Imports between your configured layers and database access outside allowed layers |

Behavior choices: `save()` in a loop is not reported by default (record saves run validation and hooks), using SQL
functions is never a violation by itself, and no rule suggests replacing record saves with bulk SQL.

## How calls are recognised

Rules look at real PocketBase API use, not method names. Calls named `where`, `select`, `save` or `exp` on other
objects are not reported. Every rule takes its receivers from the same shared analysis.

- JSVM globals are resolved through scope analysis: a parameter or variable named `$app` is not the global.
- SDK clients are tracked from `import`/`require` of `pocketbase` and instances created from it, through aliases,
  destructuring and `const` bindings in the same file.
- App receivers are `$app`, `e.app` in hook/route/cron handlers, `migrate((app) => ...)` and `runInTransaction`
  callback parameters, function parameters recognised as below, and `const` aliases of all of these; dbx builders
  are tracked from `app.db()` and `app.recordQuery()`.
- Function parameters are app, `$dbx` or `app.db()` receivers when:
  - with type information (typescript-eslint parser services), their declared type is a pb-query/jsvm type declared
    inside a pb-query package (`JsvmApp`, `JsvmDbApp`, `JsvmRecordsApp`, `JsvmRecordSqlApp`, `JsvmAuthRecordsApp`,
    `JsvmCollectionsApp`, `JsvmUnsafeRecordsApp` for apps, `JsvmDbx` for `$dbx`, `JsvmDb`
    for `app.db()`) or a type named in the settings below;
  - without type information, their name is listed in the settings, or their type annotation names a type listed there.
- pb-query adapters are recognised from `pb-query/jsvm` (`createDbx`, `createRecords`, `createRecordSql`,
  `createSchemaSql`, `createAuthRecords`, `createCollections`, `createUnsafeRecords`, and `db` and `records` of a
  `createContext` result, through `const` aliases and destructuring) and `pb-query/sdk` (`createRecords`, `createAuth`,
  `createBatch`, `createFiles`, `createRealtime`, `createCollections`), and with type information from function parameters typed `JsvmContext`
  (`(ctx: JsvmContext)` and `({ db }: JsvmContext)`), so their terminals (`fetch`, `fetchFirst`, `fetchOne`, `fetchAll`,
  `fetchPage`, `getOne`, `execute`, `create`, `update`, `delete`; the `fetch*` of `values`, `withCtes` and
  `returning(...)` queries and of `createSchemaSql` included, and the reads, writes and `send()` that
  [no-query-in-loop](docs/rules/no-query-in-loop.md) lists for the other adapters) count as reads and writes in `no-query-in-loop`,
  `no-unbounded-query`, `layer-boundaries` and `no-global-app-in-transaction`. The adapters of `pb-query/sdk` talk
  to the Record API and never get the JSVM transaction rule.
- A factory is found the same way through every form of loading it: named, renamed and namespace imports
  (`import * as pbq from "pb-query/jsvm"`), `const { createContext: make } = require("pb-query/jsvm")`, a `const` alias of
  `require("pb-query/jsvm")` (`const q = require(...); const alias = q; alias.createDbx(app)`), `require("pb-query/jsvm").createContext(app)`
  and `const` aliases of the function itself.
- A local bundle loaded in a hook (`` require(`${__hooks}/lib/posts.js`) ``) is followed only when its exports are verified:
  with type information, when the type of the called export is declared by pb-query's `jsvm` or `sdk` adapters; without
  it, through a `modules` entry in the settings below. An entry matches a `require` whose path ends, in its static text
  (a string, the last part of a template literal, or the right side of a `+`), with `require`, and maps each export
  name of the bundle to the pb-query export it is, as `{ source: "pb-query/jsvm" | "pb-query/sdk", name }`. Exports
  the entry does not list, and values of any other shape (a bare string included), stay unknown.

Settings (all optional; nothing is configured by default):

```js
{
  settings: {
    "pb-eslint": {
      appParams: ["app", "txApp"], // parameter names that hold a PocketBase app (untyped code)
      appTypes: ["AppLike"], // type names of such parameters (annotation, or the declared type with type information)
      transactionWrappers: [{ name: "inTransaction", callbackArg: 1 }], // inTransaction(app, (txApp) => ...)
      dbxParams: ["dbx"], dbxTypes: ["DbxLike"],
      dbParams: ["db"], dbTypes: ["DbLike"],
      // local bundles that re-export pb-query factories, by the static end of their require path
      modules: [
        {
          require: "/lib/posts.js",
          exports: {
            createContext: { source: "pb-query/jsvm", name: "createContext" },
            remoteRecords: { source: "pb-query/sdk", name: "createRecords" },
          },
        },
      ],
    },
  },
}
```

The first parameter of a callback passed as argument `callbackArg` (0-based) of a call to a listed transaction
wrapper is an app receiver. `no-global-app-in-transaction` still recognises transactions only from
`runInTransaction` calls. Shadowing is respected: a local binding with a listed name that is not a parameter is not
a receiver, and an unrelated object with the same name is not one either.

## Limits

- A `createBatch` batch is the one value followed through a `let` binding, when every value of the binding is a batch.
- Tracking is syntactic and file-local. Values passed through other functions, mutable variables or other modules
  are not followed; the analysis is not complete data-flow analysis.
- Provenance is lost, and nothing is reported, at a shadowed `require`, a local function or module that only shares a
  pb-query name (`require("./pb-query/jsvm")`), a `require` path with no static end matching a `modules` entry, a bundle
  whose exports are neither typed nor mapped, and a `let`/`var` alias or destructuring. A bundle that exports only its
  own functions (say `run`) is not looked into: lint the bundle's sources for the pb-query calls inside it.
- Without type information non-constant values in query text are reported, never assumed safe. With
  `@typescript-eslint/parser` and a TypeScript program, values typed as number literal unions pass
  `no-unsafe-query-interpolation`; string-typed values never do in filter and condition text. In the identifier
  sinks (`select`, `andSelect`, `orderBy`, `andOrderBy`, `groupBy`, `andGroupBy`) a `const` holding a validated
  column name, or a string literal type whose members are all validated column names (such as a `nameOf()` result),
  is accepted; nothing is exempt by its name alone.
- Rules perform no I/O (no database, network, file writes, code generation or builds) and offer no autofixes.
- Some missed calls are a limit of the analysis, not a disabled rule or an excluded file. These are the provenance cases
  above and calls whose app cannot be established in `no-global-app-in-transaction`. `tests/config-comparison.test.ts`
  lints the goal's section 5-9 cases with the 0.3.0-equivalent and the new settings, and compares the diagnostics with
  those of the 42683cc rule sources.
- Rules do not duplicate ESLint/TypeScript core rules, Prettier, or naming and style conventions.

Verified with ESLint 10.16.0 and typescript-eslint 8.75.0; see the [repository README](../../README.md) for all
verified versions.
