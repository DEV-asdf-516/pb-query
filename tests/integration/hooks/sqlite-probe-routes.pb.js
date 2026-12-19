/* global routerAdd, __hooks, require, $dbx */
routerAdd("GET", "/api/pb-query-test/sqlite-probe", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/sqlite-probe.js`);
  return e.json(200, lib.probe(e.app, $dbx));
});
