/* global routerAdd, require */
// Sample hook with mistakes that pb-eslint's recommended preset reports.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load modules with require
const path = require("node:path");
const limit = 5;

routerAdd("GET", "/api/example/posts/{title}", (e) => {
  const title = e.request.pathValue("title");
  const rows = e.app.findRecordsByFilter("posts", `title = '${title}'`, "", limit, 0);
  return e.json(200, { rows, file: path.basename("x.txt") });
});
