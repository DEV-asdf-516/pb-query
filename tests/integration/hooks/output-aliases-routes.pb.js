/* global routerAdd, __hooks, require, $dbx */
routerAdd("GET", "/api/pb-query-test/output-aliases/{action}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/output-aliases.js`);
  const key = e.request.url.query().get("key");
  switch (e.request.pathValue("action")) {
    case "native":
      return e.json(200, lib.native(e.app, key));
    case "adapter":
      return e.json(200, lib.adapter(e.app, $dbx, key));
    default:
      return e.json(200, lib.shapes(e.app, $dbx));
  }
});
