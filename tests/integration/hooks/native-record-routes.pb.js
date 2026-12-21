/* global routerAdd, onRecordUpdate, onRecordDelete, __hooks, require */
routerAdd("POST", "/api/pb-query-test/native-record/{bundler}/{case}/{side}/{outcome}", (e) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- PocketBase hooks load CommonJS bundles inside the handler
  const lib = require(`${__hooks}/native-record-${e.request.pathValue("bundler")}.js`);
  return e.json(200, lib.run(e.app, e.request.pathValue("case"), e.request.pathValue("side"), e.request.pathValue("outcome")));
});

// Lists the Record events in order and writes a column the caller did not set.
onRecordUpdate((e) => {
  const name = e.record.collection().name;
  if (name === "items") e.record.set("internal", `hooked ${e.record.getString("title")}`);
  e.next();
  e.app.store().set("nr_events", `${e.app.store().get("nr_events") || ""}update ${name};`);
}, "items", "accounts");

onRecordDelete((e) => {
  if (e.record.getString("title") === "kept by a hook") throw new Error("the hook keeps this record");
  const name = e.record.collection().name;
  e.next();
  e.app.store().set("nr_events", `${e.app.store().get("nr_events") || ""}delete ${name};`);
}, "items", "labels", "remarks");
