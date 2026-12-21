/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/jsvm-dynamic/{bundler}/{action}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/jsvm-dynamic-${e.request.pathValue("bundler")}.js`);
  return e.json(200, lib[e.request.pathValue("action")](e.app));
});
