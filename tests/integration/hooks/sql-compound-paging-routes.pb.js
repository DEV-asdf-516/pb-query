/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/sql-compound-paging/{case}/{arg}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/sql-compound-paging.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("case")));
});
