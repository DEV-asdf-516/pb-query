/* global routerAdd, onRecordCreate, onRecordUpdate, onRecordViewRequest, __hooks, require, $dbx */
routerAdd("GET", "/api/pb-query-test/record-access/{case}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/jsvm-record-access.js`);
  return e.json(200, lib.run(e.app, $dbx, e.request.pathValue("case"), e.auth));
});

// Counts Record saves that reached the record hooks, so specs can tell app.save from direct SQL.
onRecordUpdate((e) => {
  e.next();
  const key = `pbq_updated:${e.record.id}`;
  e.app.store().set(key, (e.app.store().get(key) || 0) + 1);
}, "ra_items");

onRecordViewRequest((e) => {
  if (e.requestInfo().query.touch === "1") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
    require(`${__hooks}/jsvm-record-access.js`).touch(e.app, e.record);
  }
  return e.next();
}, "ra_items");

// Changes a field while the Record is saved, and counts the saves that went through.
onRecordCreate((e) => {
  e.record.set("stamp", `created ${e.record.getString("title")}`);
  e.next();
  e.app.store().set("pbq_docs_saved", (e.app.store().get("pbq_docs_saved") || 0) + 1);
}, "ra_docs");

onRecordUpdate((e) => {
  e.record.set("stamp", `updated ${e.record.getString("title")}`);
  e.next();
  e.app.store().set("pbq_docs_saved", (e.app.store().get("pbq_docs_saved") || 0) + 1);
}, "ra_docs");
