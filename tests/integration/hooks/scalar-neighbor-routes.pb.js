/* global routerAdd, __hooks, require */
routerAdd("POST", "/api/pb-query-test/scalar-neighbor/setup", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/scalar-neighbor.js`).setup(e.app));
});

routerAdd("GET", "/api/pb-query-test/scalar-neighbor/{form}/{id}/{direction}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/scalar-neighbor.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("form"), e.request.pathValue("id"), e.request.pathValue("direction")));
});
