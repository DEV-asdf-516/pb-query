# pb/no-global-app-in-transaction

Disallows `$app` or the outer app inside a `runInTransaction` callback.

Inside `app.runInTransaction((txApp) => ...)` only `txApp` runs in the transaction. Using `$app`, or the app the
transaction was started from, writes outside it: those writes are not rolled back and can deadlock on SQLite.

## Options

None.

## Examples

Incorrect:

```js
$app.runInTransaction((txApp) => {
  $app.save(record);
});
```

Correct:

```js
$app.runInTransaction((txApp) => {
  txApp.save(record);
});
```

## Limits

Transactions are recognised on `$app`, `e.app` in handlers, migrate and transaction app parameters and their const
aliases. Apps reached through helper functions called inside the callback are not analysed.
