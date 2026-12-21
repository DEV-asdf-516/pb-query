/* global routerAdd, __hooks, require */
routerAdd("GET", "/api/pb-query-test/filter-grammar/{bundler}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/filter-grammar-${e.request.pathValue("bundler")}.js`).run(e.app));
});
