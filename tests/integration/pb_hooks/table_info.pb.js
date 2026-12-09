/* global arrayOf, DynamicModel, $apis */
routerAdd(
  "GET",
  "/api/pb-query-test/table-info/{name}",
  (e) => {
    const rows = arrayOf(new DynamicModel({ name: "", type: "", notnull: 0 }));
    e.app
      .db()
      .newQuery('SELECT name, type, "notnull" FROM pragma_table_info({:name}) ORDER BY name')
      .bind({ name: e.request.pathValue("name") })
      .all(rows);
    return e.json(200, rows);
  },
  $apis.requireSuperuserAuth(),
);
