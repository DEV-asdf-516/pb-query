/* global routerAdd, __hooks, require, $dbx */
routerAdd("GET", "/api/pb-query-test/query-shapes/{case}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/sql-query-shapes.js`);
  return e.json(200, lib.run(e.app, $dbx, e.request.pathValue("case")));
});
