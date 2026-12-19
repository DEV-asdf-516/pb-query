/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/sql-operators/{case}/{arg}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/sql-operators.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("case"), e.request.pathValue("arg")));
});
