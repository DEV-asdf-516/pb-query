/* global routerAdd, onRecordValidate, onRecordDelete, onRecordAfterDeleteSuccess, onRecordCreate, BadRequestError, __hooks, require */
routerAdd("GET", "/api/pb-query-test/jsvm-unsafe/{bundler}/{action}/{name}/{side}/{outcome}/{tag}", (e) => {
  const value = (name) => e.request.pathValue(name);
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/jsvm-unsafe-${value("bundler")}.js`);
  return e.json(200, lib[value("action")](e.app, value("name"), value("side"), value("outcome"), value("tag")));
});

onRecordValidate((e) => {
  e.app.store().set("ju_events", `${e.app.store().get("ju_events") || ""}validate;`);
  e.next();
}, "items");

onRecordCreate((e) => {
  e.next();
  e.app.store().set("ju_events", `${e.app.store().get("ju_events") || ""}create;`);
}, "items");

onRecordDelete((e) => {
  e.app.store().set("ju_events", `${e.app.store().get("ju_events") || ""}delete ${e.record.id} ${e.app.isTransactional()};`);
  if (e.record.getString("title") === "kept by a hook") throw new BadRequestError("the hook keeps this record");
  e.next();
}, "items", "remarks", "accounts", "profiles", "groups", "labels");

onRecordAfterDeleteSuccess((e) => {
  e.app.store().set("ju_events", `${e.app.store().get("ju_events") || ""}deleted ${e.record.id};`);
  e.next();
}, "items", "remarks", "accounts", "profiles", "groups", "labels");
