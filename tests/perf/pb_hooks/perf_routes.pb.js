// Handlers run in pooled JSVM runtimes and cannot share file-level helpers, so each one requires the bundled runtime.
routerAdd("POST", "/api/pbperf/{action}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const runtime = require(`${__hooks}/pbperf/runtime.js`);
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- variant bundles are CommonJS too
  const load = (bundle) => require(`${__hooks}/pbperf/${bundle}.js`);
  return e.json(200, runtime.handle(e.app, $dbx, load, e.request.pathValue("action"), e.requestInfo().body));
});

routerAdd(
  "POST",
  "/api/pbperf-admin/explain",
  (e) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
    const runtime = require(`${__hooks}/pbperf/runtime.js`);
    return e.json(200, runtime.explain(e.app, e.requestInfo().body.sql));
  },
  $apis.requireSuperuserAuth(),
);
