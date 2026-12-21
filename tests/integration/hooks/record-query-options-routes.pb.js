/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/record-query-options/{bundler}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/record-query-options-${e.request.pathValue("bundler")}.js`).run(e.app));
});
