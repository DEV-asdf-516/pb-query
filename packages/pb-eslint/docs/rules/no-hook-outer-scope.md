# pb/no-hook-outer-scope

Disallows references from PocketBase handlers to bindings declared outside the handler.

PocketBase serializes the callbacks passed to `routerAdd`, `routerUse`, `cronAdd` and the `on*` hook registrations
and runs them in isolated VMs. Variables, functions and imports declared at module level are not available there.
Declare what you need inside the handler, or `require()` a module inside it (for example
``require(`${__hooks}/lib.js`)``).

`configs.jsvm(files)` enables this rule for the given files only.

## Options

None.

## Examples

Incorrect:

```js
const limit = 10;
routerAdd("GET", "/posts", (e) => e.json(200, { limit }));
```

Correct:

```js
routerAdd("GET", "/posts", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  return e.json(200, lib.list(e.app, 10));
});
```

## Limits

Only registrations through the global `routerAdd`, `routerUse`, `cronAdd` and `on*` functions are checked; a local
function with the same name is not PocketBase and is ignored. Every function literal passed to such a call
(handlers and middlewares) is treated as a handler. Globals (configured or implicit) are always allowed. Handlers
passed by reference (a named function declared elsewhere) are not analysed.
