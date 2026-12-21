/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/jsvm-finders/{bundler}/{mode}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/jsvm-finders-${e.request.pathValue("bundler")}.js`);
  return e.json(200, e.request.pathValue("mode") === "writes" ? lib.writes(e.app) : lib.run(e.app, e.request.pathValue("mode")));
});
