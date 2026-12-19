/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/sql-scalar-functions/{case}/{arg}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/sql-scalar-functions.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("case")));
});
