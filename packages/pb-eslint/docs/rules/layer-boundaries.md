# pb/layer-boundaries

Enforces user-defined import boundaries between layers and keeps PocketBase database access in the layers you
choose. The rule encodes no project layout: it does nothing for files outside the configured layers, and it is not
part of `configs.strict` because it needs options.

## Options

```ts
{
  layers: { name: string; files: string[] }[];
  allow: { from: string; to: string[] }[];
  dbAccess?: string[];
  transactionControl?: string[];
}
```

- `layers`: layer names with glob patterns (`**`, `*`, `?`) matched against paths relative to the ESLint working
  directory. A file belongs to the first layer whose pattern matches.
- `allow`: which layers each layer may import from. Imports within the same layer are always allowed.
- `dbAccess`: layers that may call JSVM app database methods (`db`, `recordQuery`, `runInTransaction`, `find*`,
  `count*`, `save*`, `delete*`) or run pb-query adapters (`fetch`, `fetchFirst`, `fetchOne`, `fetchAll`,
  `fetchPage` on `createDbx`, `createRecords` and `createRecordSql` from `pb-query/jsvm`, `createDbx` `execute()`,
  `create`/`update`/`delete` of the JSVM Record adapter, and the terminals of `createRecords` from `pb-query/sdk`:
  `fetch`, `fetchFirst`, `fetchOne`, `fetchAll`, `fetchPage`, `getOne`, `create`, `update`, `delete`). The other adapters
  count with every method that [no-query-in-loop](no-query-in-loop.md) lists as a read, a write or a batch `send()`:
  `createAuthRecords`, `createCollections` and `createUnsafeRecords` from `pb-query/jsvm`, and `createAuth`, `createBatch`,
  `createFiles`, `createRealtime` and `createCollections` from `pb-query/sdk`. Building a
  query without a terminal, queueing batch items and file URLs are not access. Apps include function parameters recognised through the `pb-eslint`
  settings or pb-query types (see the README). When omitted, database access is not restricted. Calls on a plain
  `pocketbase` JS SDK client are not counted.
- `transactionControl`: layers that may start a transaction with `app.runInTransaction(...)`. When set,
  `runInTransaction` is no longer database access: it is allowed in these layers and reported elsewhere
  (`transactionControl`), whatever `dbAccess` says. Starting a transaction grants nothing else: inside and outside the
  callback, running pb-query queries (`ctx.db` reads and writes, `ctx.records` reads, saves and deletes) and native
  app calls (`db()`, `recordQuery()`, `find*`, `save*`, ...) on `txApp`, its aliases or a configured wrapper's app are
  still database access checked against `dbAccess`. Creating a Context from `txApp`, calling a repository with it and
  building queries without running them are allowed. When omitted, `runInTransaction` counts as database access as
  before. A repository's `dbAccess` does not exempt it from `no-global-app-in-transaction`.

```js
{
  rules: {
    "pb/layer-boundaries": ["error", {
      layers: [{ name: "routes", files: ["pb_hooks/routes/**"] }, { name: "data", files: ["pb_hooks/data/**"] }],
      allow: [{ from: "routes", to: ["data"] }],
      dbAccess: ["data"],
    }],
  },
}
```

With a service layer that coordinates transactions and a repository layer that runs queries:

```js
{
  rules: {
    "pb/layer-boundaries": ["error", {
      layers: [{ name: "service", files: ["pb_hooks/service/**"] }, { name: "repository", files: ["pb_hooks/repository/**"] }],
      allow: [{ from: "service", to: ["repository"] }],
      dbAccess: ["repository"],
      transactionControl: ["service"],
    }],
  },
}
```

```js
// pb_hooks/service/posts.js
e.app.runInTransaction((txApp) => {
  const ctx = createContext(txApp); // allowed: starting a transaction and building a Context
  repository.save(ctx, data); // allowed: the repository runs the query
  ctx.records.create(POSTS, data); // reported: dbAccess
});
```

## Examples

Incorrect (with the options above, in `pb_hooks/routes/posts.js`):

```js
routerAdd("GET", "/posts", (e) => e.json(200, e.app.findRecordsByFilter(POSTS, "")));
```

Correct:

```js
const data = require("../data/posts.js"); // routes may import data
```

## Limits

Only relative and absolute static specifiers are resolved (trying `.ts`, `.js` and `index` variants); bare package
specifiers, path aliases and computed specifiers such as `` `${__hooks}/...` `` are not checked. Database calls are
recognised with the same app receiver tracking as the other rules.
