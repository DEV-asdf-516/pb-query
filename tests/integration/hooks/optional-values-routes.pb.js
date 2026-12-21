/* global routerAdd, __hooks, require */
routerAdd("POST", "/api/pb-query-test/optional-values/{bundler}/{action}/{side}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/optional-values-${e.request.pathValue("bundler")}.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("action"), e.request.pathValue("side"), e.requestInfo().body));
});
