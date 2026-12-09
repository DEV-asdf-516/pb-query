/* global routerAdd, __hooks, require, $dbx */
routerAdd("GET", "/api/pb-query-test/jsvm-writes/{bundler}/{case}/{arg}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/writes-${e.request.pathValue("bundler")}.js`);
  return e.json(200, lib.run(e.app, $dbx, e.request.pathValue("case"), e.request.pathValue("arg")));
});

routerAdd("GET", "/api/pb-query-test/created-marks/{title}", (e) => {
  return e.json(200, { marked: e.app.store().has(`pbq_created:${e.request.pathValue("title")}`) });
});
