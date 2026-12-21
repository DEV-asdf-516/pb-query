/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/collection-rules/{bundler}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-rules-${e.request.pathValue("bundler")}.js`).run(e.app));
});
