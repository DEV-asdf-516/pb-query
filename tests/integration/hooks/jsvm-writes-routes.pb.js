/* global routerAdd, onRecordValidate, onRecordCreate, onRecordUpdate, onRecordDelete, onRecordAfterCreateSuccess, onRecordAfterCreateError, BadRequestError, __hooks, require */
routerAdd("POST", "/api/pb-query-test/jsvm-writes/{bundler}/{case}/{side}/{outcome}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/jsvm-writes-${e.request.pathValue("bundler")}.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("case"), e.request.pathValue("side"), e.request.pathValue("outcome")));
});

// Each hook lists its event and whether its app is transactional; the titles choose what the hooks refuse.
onRecordValidate((e) => {
  e.app.store().set("jw_events", `${e.app.store().get("jw_events") || ""}validate ${e.app.isTransactional()};`);
  if (e.record.getString("title") === "refused by a hook") throw new BadRequestError("the hook refuses this title");
  e.next();
}, "items");

onRecordCreate((e) => {
  e.record.set("internal", `created ${e.record.getString("title")}`);
  e.next();
  e.app.store().set("jw_events", `${e.app.store().get("jw_events") || ""}create ${e.app.isTransactional()};`);
}, "items");

onRecordUpdate((e) => {
  e.next();
  e.app.store().set("jw_events", `${e.app.store().get("jw_events") || ""}update ${e.app.isTransactional()};`);
}, "items");

onRecordDelete((e) => {
  e.next();
  e.app.store().set("jw_events", `${e.app.store().get("jw_events") || ""}delete ${e.app.isTransactional()};`);
}, "items");

onRecordAfterCreateSuccess((e) => {
  e.app.store().set("jw_events", `${e.app.store().get("jw_events") || ""}created;`);
  e.next();
}, "items");

onRecordAfterCreateError((e) => {
  e.app.store().set("jw_events", `${e.app.store().get("jw_events") || ""}not created;`);
  e.next();
}, "items");
