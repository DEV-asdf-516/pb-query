/* global onRecordCreate */
// Marks every Record API create of a team so specs can tell Record saves (hooks run) from SQL inserts (hooks skipped).
onRecordCreate((e) => {
  e.next();
  e.app.store().set(`pbq_created:${e.record.getString("title")}`, true);
}, "teams");
