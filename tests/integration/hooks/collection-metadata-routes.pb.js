/* global routerAdd, __hooks, require, $dbx */
routerAdd("POST", "/api/pb-query-test/collection-metadata/setup", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).setup(e.app, e.requestInfo().body.links));
});

routerAdd("GET", "/api/pb-query-test/collection-metadata/external-auths/{id}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).externalAuths(e.app, e.request.pathValue("id")));
});

routerAdd("GET", "/api/pb-query-test/collection-metadata/without-id", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).withoutId());
});

routerAdd("GET", "/api/pb-query-test/collection-metadata/live/{name}/{kind}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).live(e.app, e.request.pathValue("name"), e.request.pathValue("kind")));
});

routerAdd("POST", "/api/pb-query-test/collection-metadata/change-rule", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).changeRule(e.app, e.requestInfo().body.name, e.requestInfo().body.rule, e.requestInfo().body.outcome));
});

routerAdd("GET", "/api/pb-query-test/collection-metadata/missing", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).missing(e.app));
});

routerAdd("GET", "/api/pb-query-test/collection-metadata/members/{adapters}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).members(e.app, $dbx, e.request.pathValue("adapters")));
});

routerAdd("GET", "/api/pb-query-test/collection-metadata/collection-argument/{id}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  return e.json(200, require(`${__hooks}/collection-metadata.js`).collectionArgument(e.app, e.request.pathValue("id")));
});
