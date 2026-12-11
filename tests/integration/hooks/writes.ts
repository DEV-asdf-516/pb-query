import { collection, f } from "pb-query";
import { createDbx, createRecords, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { count } from "pb-query/sql";

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }), level: f.number() });
const TEAMS = collection("teams", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  members: f.relation("members", { multi: true }),
});

function teamCount(app: JsvmApp, dbx: JsvmDbx, prefix: string): number {
  return createDbx(app, dbx).select(count().as("n")).from(TEAMS).where(TEAMS.title.startsWith(prefix)).fetchOne().n;
}

function errorName(run: () => void): string {
  try {
    run();
    return "none";
  } catch (error) {
    return (error as Error).name;
  }
}

export function run(app: JsvmApp, dbx: JsvmDbx, name: string, arg: string): unknown {
  const db = createDbx(app, dbx);
  const records = createRecords(app);
  try {
    switch (name) {
      case "record-create":
        return records.create(TEAMS, { title: arg });
      case "record-update-delete": {
        const created = records.create(TEAMS, { title: arg });
        const updated = records.update(TEAMS, created.id, { title: `${arg}-renamed` });
        records.delete(TEAMS, created.id);
        return { updated, remaining: teamCount(app, dbx, arg) };
      }
      case "record-returning": {
        const none = records.create(TEAMS, { title: arg }, { returning: "none" });
        const native = records.create(TEAMS, { title: `${arg}-native` }, { returning: "native" });
        const updated = records.update(TEAMS, native, { title: `${arg}-again` }, { returning: "native" });
        return { none: none === undefined, same: updated === native, title: updated.getString("title"), saved: teamCount(app, dbx, arg) };
      }
      case "record-invalid":
        return records.create(TEAMS, { title: "" });
      case "sql-insert":
        db.insertInto(TEAMS)
          .values([{ title: arg }, { title: `${arg}-second` }])
          .execute();
        return { inserted: teamCount(app, dbx, arg) };
      case "unguarded": {
        const levelOf = () => db.select(MEMBERS.level).from(MEMBERS).where(MEMBERS.nickname.eq("ann")).fetchOne().level;
        const teamsBefore = teamCount(app, dbx, "");
        const levelBefore = levelOf();
        const errors = {
          deleteWithoutWhere: errorName(() => db.deleteFrom(TEAMS).execute()),
          updateWithEmptyCondition: errorName(() => db.update(TEAMS).set({ title: "x" }).where(TEAMS.id.notIn([])).execute()),
          authCollectionUpdate: errorName(() => db.update(MEMBERS).set({ level: 1 }).where(MEMBERS.nickname.eq("ann")).execute()),
        };
        return { errors, teamsUnchanged: teamCount(app, dbx, "") === teamsBefore, levelUnchanged: levelOf() === levelBefore };
      }
      case "opt-in": {
        db.update(MEMBERS).set({ level: Number(arg) }).where(MEMBERS.nickname.eq("ann")).allowProtectedTable().execute();
        const level = db.select(MEMBERS.level).from(MEMBERS).where(MEMBERS.nickname.eq("ann")).fetchOne().level;
        db.deleteFrom(TEAMS).allRows().execute();
        return { level, teams: teamCount(app, dbx, "") };
      }
      case "transaction": {
        let inside = -1;
        let error = "";
        try {
          app.runInTransaction((txApp) => {
            createDbx(txApp, dbx)
              .insertInto(TEAMS)
              .values([{ title: `${arg}-sql-1` }, { title: `${arg}-sql-2` }])
              .execute();
            createRecords(txApp).create(TEAMS, { title: `${arg}-record` });
            inside = teamCount(txApp, dbx, arg);
            throw new Error("roll back");
          });
        } catch (thrown) {
          error = String((thrown as Error).message);
        }
        return { inside, after: teamCount(app, dbx, arg), rolledBack: error.includes("roll back") };
      }
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: (error as Error).name, message: String((error as Error).message) };
  }
}
