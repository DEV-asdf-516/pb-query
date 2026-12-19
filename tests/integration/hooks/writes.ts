import { collection, f } from "pb-query";
import { createContext, createDbx, createRecords, type JsvmApp, type JsvmContext } from "pb-query/jsvm";
import { count } from "pb-query/sql";

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }), level: f.number() });
const TEAMS = collection("teams", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  members: f.relation("members", { multi: true }),
});

function teamCount(app: JsvmApp, prefix: string): number {
  return createDbx(app).select(count().as("n")).from(TEAMS).where(TEAMS.title.startsWith(prefix)).fetchOne().n;
}

const titlesOf = (ctx: JsvmContext, prefix: string) =>
  ctx.db.select(TEAMS.title).from(TEAMS).where(TEAMS.title.startsWith(prefix)).orderBy(TEAMS.title.asc()).fetch().map((row) => row.title);

function errorName(run: () => void): string {
  try {
    run();
    return "none";
  } catch (error) {
    return (error as Error).name;
  }
}

const isTransactional = (app: JsvmApp) => (app as unknown as { isTransactional(): boolean }).isTransactional();

/** A repository that writes through the Context it is given: one SQL insert and one Record create (which fires the save hooks). */
const repository = {
  save(ctx: JsvmContext, prefix: string) {
    ctx.db.insertInto(TEAMS).values({ title: `${prefix}-sql` }).execute();
    return ctx.records.create(TEAMS, { title: `${prefix}-record` });
  },
  saveInvalid(ctx: JsvmContext) {
    return ctx.records.create(TEAMS, { title: "" });
  },
};

/**
 * A service that starts the transaction and hands the txApp Context to the repository, re-reads its writes in the same
 * transaction, then ends normally, throws, or fails validation. The request's prefix names its rows and its error.
 */
function service(app: JsvmApp, prefix: string, ending: "commit" | "throw" | "invalid") {
  let seen: string[] = [];
  try {
    app.runInTransaction((txApp) => {
      const tx = createContext(txApp);
      repository.save(tx, prefix);
      seen = titlesOf(tx, `${prefix}-`);
      if (ending === "invalid") repository.saveInvalid(tx);
      if (ending === "throw") throw new Error(`roll back ${prefix}`);
    });
    return { request: prefix, seen, error: "none" };
  } catch (error) {
    return { request: prefix, seen, error: String((error as Error).message) };
  }
}

/** The outer callback's txApp starts a second transaction; both callbacks write, and the outer one throws. */
function nested(app: JsvmApp, prefix: string) {
  let observed: Record<string, unknown> = {};
  let error = "";
  try {
    app.runInTransaction((txApp) => {
      createDbx(txApp).insertInto(TEAMS).values({ title: `${prefix}-outer` }).execute();
      txApp.runInTransaction((innerApp) => {
        createRecords(innerApp).create(TEAMS, { title: `${prefix}-inner` });
        observed = { outer: isTransactional(txApp), inner: isTransactional(innerApp), innerSees: titlesOf(createContext(innerApp), `${prefix}-`) };
      });
      observed = { ...observed, outerSees: titlesOf(createContext(txApp), `${prefix}-`) };
      throw new Error("roll back");
    });
  } catch (thrown) {
    error = String((thrown as Error).message);
  }
  return { app: isTransactional(app), ...observed, rolledBack: error.includes("roll back") };
}

export function run(app: JsvmApp, name: string, arg: string): unknown {
  const db = createDbx(app);
  const records = createRecords(app);
  try {
    switch (name) {
      case "record-create":
        return records.create(TEAMS, { title: arg });
      case "record-update-delete": {
        const created = records.create(TEAMS, { title: arg });
        const updated = records.update(TEAMS, created.id, { title: `${arg}-renamed` });
        records.delete(TEAMS, created.id);
        return { updated, remaining: teamCount(app, arg) };
      }
      case "record-returning": {
        const none = records.create(TEAMS, { title: arg }, { returning: "none" });
        const native = records.create(TEAMS, { title: `${arg}-native` }, { returning: "native" });
        const updated = records.update(TEAMS, native, { title: `${arg}-again` }, { returning: "native" });
        return { none: none === undefined, same: updated === native, title: updated.getString("title"), saved: teamCount(app, arg) };
      }
      case "record-invalid":
        return records.create(TEAMS, { title: "" });
      case "sql-insert":
        db.insertInto(TEAMS)
          .values([{ title: arg }, { title: `${arg}-second` }])
          .execute();
        return { inserted: teamCount(app, arg) };
      case "unguarded": {
        const levelOf = () => db.select(MEMBERS.level).from(MEMBERS).where(MEMBERS.nickname.eq("ann")).fetchOne().level;
        const teamsBefore = teamCount(app, "");
        const levelBefore = levelOf();
        const errors = {
          deleteWithoutWhere: errorName(() => db.deleteFrom(TEAMS).execute()),
          updateWithEmptyCondition: errorName(() => db.update(TEAMS).set({ title: "x" }).where(TEAMS.id.notIn([])).execute()),
          authCollectionUpdate: errorName(() => db.update(MEMBERS).set({ level: 1 }).where(MEMBERS.nickname.eq("ann")).execute()),
        };
        return { errors, teamsUnchanged: teamCount(app, "") === teamsBefore, levelUnchanged: levelOf() === levelBefore };
      }
      case "opt-in": {
        db.update(MEMBERS).set({ level: Number(arg) }).where(MEMBERS.nickname.eq("ann")).allowProtectedTable().execute();
        const level = db.select(MEMBERS.level).from(MEMBERS).where(MEMBERS.nickname.eq("ann")).fetchOne().level;
        db.deleteFrom(TEAMS).allRows().execute();
        return { level, teams: teamCount(app, "") };
      }
      case "transaction": {
        let inside = -1;
        let error = "";
        try {
          app.runInTransaction((txApp) => {
            createDbx(txApp)
              .insertInto(TEAMS)
              .values([{ title: `${arg}-sql-1` }, { title: `${arg}-sql-2` }])
              .execute();
            createRecords(txApp).create(TEAMS, { title: `${arg}-record` });
            inside = teamCount(txApp, arg);
            throw new Error("roll back");
          });
        } catch (thrown) {
          error = String((thrown as Error).message);
        }
        return { inside, after: teamCount(app, arg), rolledBack: error.includes("roll back") };
      }
      case "context": {
        const ctx = createContext(app);
        ctx.db.insertInto(TEAMS).values([{ title: `${arg}-a` }, { title: `${arg}-b` }]).execute();
        ctx.db.update(TEAMS).set({ title: `${arg}-renamed` }).where(TEAMS.title.eq(`${arg}-a`)).execute();
        ctx.db.deleteFrom(TEAMS).where(TEAMS.title.eq(`${arg}-b`)).execute();
        const created = ctx.records.create(TEAMS, { title: `${arg}-record` });
        return { titles: titlesOf(ctx, `${arg}-`), read: ctx.records.select(TEAMS.title).from(TEAMS).where(TEAMS.id.eq(created.id)).fetchOne() };
      }
      case "context-transaction": {
        const outer = createContext(app);
        let seen: Record<string, string[]> = {};
        let error = "";
        try {
          app.runInTransaction((txApp) => {
            const tx = createContext(txApp);
            tx.db.insertInto(TEAMS).values({ title: `${arg}-sql` }).execute();
            tx.records.create(TEAMS, { title: `${arg}-record` });
            seen = { inside: titlesOf(tx, `${arg}-`), outside: titlesOf(outer, `${arg}-`) };
            throw new Error("roll back");
          });
        } catch (thrown) {
          error = String((thrown as Error).message);
        }
        return { ...seen, after: titlesOf(outer, `${arg}-`), rolledBack: error.includes("roll back") };
      }
      case "paired-commit":
        return service(app, arg, "commit");
      case "paired-throw":
        return service(app, arg, "throw");
      case "paired-invalid":
        return service(app, arg, "invalid");
      case "nested":
        return nested(app, arg);
      case "titles":
        return titlesOf(createContext(app), `${arg}-`);
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: (error as Error).name, message: String((error as Error).message) };
  }
}
