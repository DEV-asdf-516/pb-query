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
}
```

- `layers`: layer names with glob patterns (`**`, `*`, `?`) matched against paths relative to the ESLint working
  directory. A file belongs to the first layer whose pattern matches.
- `allow`: which layers each layer may import from. Imports within the same layer are always allowed.
- `dbAccess`: layers that may call JSVM app database methods (`db`, `recordQuery`, `runInTransaction`, `find*`,
  `count*`, `save*`, `delete*`) or run pb-query adapters (`fetch`, `fetchFirst`, `fetchOne`, `fetchAll`,
  `fetchPage` on `createDbx`, `createRecords` and `createRecordSql` from `pb-query/jsvm`, `createDbx` `execute()`,
  `create`/`update`/`delete` of the JSVM Record adapter, and the terminals of `createRecords` from `pb-query/sdk`:
  `fetch`, `fetchFirst`, `fetchOne`, `fetchAll`, `fetchPage`, `getOne`, `create`, `update`, `delete`). Building a
  query without a terminal is not access. Apps include function parameters recognised through the `pb-eslint`
  settings or pb-query types (see the README). When omitted, database access is not restricted. Calls on a plain
  `pocketbase` JS SDK client are not counted.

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
