# pb/no-global-app-in-transaction

Disallows `$app`, the outer app and pb-query adapters of it inside a `runInTransaction` callback.

Inside `app.runInTransaction((txApp) => ...)` only `txApp` runs in the transaction. Using `$app`, or the app the
transaction was started from, writes outside it: those writes are not rolled back and can deadlock on SQLite.

The rule judges by the app a call executes on. A `pb-query/jsvm` context, adapter (`createContext`, `createDbx`,
`createRecords`, `createRecordSql`, `createSchemaSql`) or query takes the app it was created from, and keeps it through
`const` aliases, destructuring, builder calls, same-file helper functions (their parameters and returns) and `let`/`var`
bindings whose every assigned value has the same app. A declaration inside the callback does not change it.

- A context or adapter of an outer app used inside the callback is reported (`outerAdapter`), reads included, also when
  it is only passed on (`repository.save(outer, data)`).
- An outer app or an alias of it used inside is reported (`outerApp`), so is `$app` (`globalApp`); creating a context
  from it inside the callback does not make it the transaction app.
- Running a query of an outer app inside (`execute()`, `fetch()`, `fetchFirst()`, `fetchOne()`, `fetchAll()`,
  `fetchPage()`) is reported (`outerQuery`), also after more builder calls, through aliases, and when a write's `execute`
  was taken off it (`const { execute: run } = remove; run()`). A union runs on its left member's app:
  `outside.union(inside).fetch()` is reported, `inside.union(outside).fetch()` is not. A run is reported once: when the
  outer context or app it comes from is already reported where it is used, the run is not reported again.
- Allowed: values made from the callback's transaction app or an alias of it, and from the app parameter of a configured
  transaction wrapper's callback; an outer query's `.query` as a subquery, `compile()`, pure `pb-query/sql` building; a
  `prepareDbxExp` plan bound with `$dbx` and run by `txApp.recordQuery(...)` (the plan selects no app; running it on an
  outer app is reported as that app's use); `createRecords` of `pb-query/sdk`, which talks to the Record API.

When the app cannot be established (values of different apps reaching the same use, results of functions of other
modules or unknown functions, dynamic dispatch, call cycles), the provenance is unknown and nothing is reported; unknown
is a separate result of the analysis, not a verdict that the call is safe. A context or adapter that existed before the
callback and is a verified pb-query object (a `JsvmContext` parameter, say) cannot be bound to the callback's
transaction app and is reported.

The pattern from the PocketBase docs, `e.app = txApp` followed by `e.next()`, is allowed: for an
`e.app.runInTransaction(callback)` in a handler, an assignment `e.app = <the callback's first parameter>` that is a
direct statement of the callback body makes `e.app` the transaction app, so `e.app` uses after it are not reported.
`e.next()` is never an app use. Still reported: `e.app` uses before that assignment, the same assignment inside an
`if`, loop, `try` block or nested function (it is not guaranteed to run, so later uses are reported too), assigning
anything other than the callback's own first parameter, and any `$app` use.

Assigning another app afterwards ends the exemption: `e.app` uses after `e.app = other` are reported again, also when that
assignment is conditional, compound (`||=`) or a destructuring target, until the next direct `e.app = txApp` statement.
Inside a loop it counts from the start of the loop. Inside a nested function it counts from the function (from the start of
the callback for a function declaration) to the end of the callback, because the function can run at any later time.

## Options

None.

## Examples

Incorrect:

```js
$app.runInTransaction((txApp) => {
  $app.save(record);
});
```

```js
const ctx = createContext($app);
$app.runInTransaction((txApp) => {
  ctx.records.create(POSTS, data); // hangs: this write waits for the transaction
});
```

```js
const remove = createDbx($app).deleteFrom(POSTS).where(POSTS.id.eq(id));
$app.runInTransaction((txApp) => {
  remove.execute(); // hangs: the query still runs on $app
});
```

```js
const remove = createDbx($app).deleteFrom(POSTS).where(POSTS.id.eq(id));
const { execute: run } = remove;
const outside = createDbx($app).select(POSTS.id).from(POSTS);
$app.runInTransaction((txApp) => {
  run(); // the write still runs on $app
  outside.union(createDbx(txApp).select(POSTS.id).from(POSTS)).fetch(); // the left member's app runs the union
});
```

```js
routerAdd("POST", "/posts", (e) => {
  const outerApp = e.app;
  e.app.runInTransaction((txApp) => {
    createContext(outerApp).records.create(POSTS, data); // a new context of the outer app
  });
});
```

```js
onRecordCreateRequest((e) => {
  e.app.runInTransaction((txApp) => {
    e.app.save(e.record); // before the reassignment: still the outer app
    e.app = txApp;
    e.next();
  });
});
```

Correct:

```js
$app.runInTransaction((txApp) => {
  txApp.save(record);
  createContext(txApp).records.create(POSTS, data);
});

onRecordCreateRequest((e) => {
  e.app.runInTransaction((txApp) => {
    e.app = txApp;
    e.next();
  });
});
```

## Limits

Transactions are recognised from `runInTransaction` calls on `$app`, `e.app` in handlers, migrate and transaction app
parameters, parameters recognised through the `pb-eslint` settings or pb-query types, and their const aliases.

- Provenance is followed within one file. Values returned from other modules, functions reached through dynamic
  dispatch (methods of objects, functions passed as values) and call cycles are unknown and not reported.
- Helper functions are followed when they are function declarations or `const` function expressions called only by
  name; a helper's arguments are bound per call for its returns, and its parameters take the app shared by every call.
  The body of a helper called inside the callback is not checked as part of the transaction, and a run on the result of a
  helper call (`read(ctx).fetch()`) is not classified as a pb-query run.
- A `let`/`var` binding counts only plain `=` assignments, regardless of their order; compound or destructuring
  assignments to it make it unknown.
- Only a detached `execute` of a `createDbx` or `createSchemaSql` write is followed; a detached select terminal throws
  when called.
- The reassignment exemption applies only to `e.app` receivers and follows source order, except for the loops and
  nested functions described above.
