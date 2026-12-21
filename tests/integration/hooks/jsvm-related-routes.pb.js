/* global routerAdd, onRecordDelete, BadRequestError, __hooks, require */
routerAdd("GET", "/api/pb-query-test/jsvm-related/{bundler}/{mode}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/jsvm-related-${e.request.pathValue("bundler")}.js`);
  const mode = e.request.pathValue("mode");
  if (mode === "seed") return e.json(200, lib.seed(e.app));
  if (mode === "models") return e.json(200, lib.models(e.app));
  if (mode === "refusals") return e.json(200, lib.refusals(e.app));
  return e.json(200, lib.run(e.app, mode, e.requestInfo()));
});

onRecordDelete((e) => {
  e.app.store().set("jr_events", `${e.app.store().get("jr_events") || ""}${e.record.id} ${e.app.isTransactional()};`);
  if (e.record.getString("provider") === "discord") throw new BadRequestError("the hook keeps discord");
  e.next();
}, "_externalAuths", "_mfas", "_otps", "_authOrigins");
