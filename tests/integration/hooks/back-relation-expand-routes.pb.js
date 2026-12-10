/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/back-relation", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/back-relation-expand.js`);
  return e.json(200, lib.run(e.app));
});
