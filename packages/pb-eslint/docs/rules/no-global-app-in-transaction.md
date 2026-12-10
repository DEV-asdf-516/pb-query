# pb/no-global-app-in-transaction

Disallows `$app` or the outer app inside a `runInTransaction` callback.

Inside `app.runInTransaction((txApp) => ...)` only `txApp` runs in the transaction. Using `$app`, or the app the
transaction was started from, writes outside it: those writes are not rolled back and can deadlock on SQLite.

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
parameters, parameters recognised through the `pb-eslint` settings or pb-query types, and their const aliases. Apps
reached through helper functions called inside the callback are not analysed. The reassignment exemption applies only
to `e.app` receivers and follows source order, except for the loops and nested functions described above.
