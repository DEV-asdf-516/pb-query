import { alias, collection, f, inSchema, table } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { add, cast, cte, excluded, fn, joinGroup, recursiveCte, row, select, star, value } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

type App = JsvmApp & RawApp;
type Params = Record<string, unknown>;

/** Plain tables: dml_up has a TEXT primary key k and a UNIQUE m, dml_log column defaults, dml_big the parameter-limit rows. */
const UP = table("dml_up", { k: f.text(), n: f.number(), m: f.number() });
const SRC = table("dml_src", { k: f.text(), n: f.number() });
const LOG = table("dml_log", { id: f.number(), note: f.text(), n: f.number() });
const BIG = table("dml_big", { id: f.number(), v: f.number() });
const U = alias(UP, "u");
/** PocketBase's default auth collection. */
const USERS = collection("users", "auth", { id: f.text({ required: true }), name: f.text() });

const SETUP = [
  "CREATE TABLE IF NOT EXISTS dml_up (k TEXT PRIMARY KEY NOT NULL, n INTEGER NOT NULL, m INTEGER NOT NULL UNIQUE)",
  "CREATE INDEX IF NOT EXISTS dml_up_n ON dml_up (n)",
  "CREATE TABLE IF NOT EXISTS dml_src (k TEXT PRIMARY KEY NOT NULL, n INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS dml_log (id INTEGER PRIMARY KEY, note TEXT NOT NULL DEFAULT 'none', n INTEGER NOT NULL DEFAULT 7)",
  "CREATE TABLE IF NOT EXISTS dml_big (id INTEGER PRIMARY KEY, v INTEGER)",
];

const RESET = [
  "DELETE FROM dml_up",
  "DELETE FROM dml_src",
  "DELETE FROM dml_log",
  "DELETE FROM dml_big",
  "INSERT INTO dml_up (k, n, m) VALUES ('a', 1, 10), ('b', 2, 20), ('c', 3, 30)",
  "INSERT INTO dml_src (k, n) VALUES ('a', 5), ('b', -1), ('z', 9)",
];

const exec = (app: App, sql: string, params: Params = {}): void => {
  app.db().newQuery(sql).bind(params).execute();
};
const reset = (app: App) => {
  for (const sql of RESET) exec(app, sql);
};

/** Every table's rows after a statement, so DSL and hand-written runs compare by database state. */
function state(app: App) {
  return {
    up: rawRows(app, "SELECT k, n, m FROM dml_up ORDER BY k", {}, { k: "", n: 0, m: 0 }),
    log: rawRows(app, "SELECT id, note, n FROM dml_log ORDER BY id", {}, { id: 0, note: "", n: 0 }),
  };
}

/** The DSL statement and the hand-written one, each from the same reset state: their results (or errors) and the state after. */
function pair(app: App, pbq: () => unknown, hand: () => unknown) {
  const side = (body: () => unknown) => {
    reset(app);
    const outcome = attempt(body);
    return { outcome, state: state(app) };
  };
  return { pbq: side(pbq), hand: side(hand) };
}

const upRows = (app: App, sql: string, params: Params = {}) => rawRows(app, sql, params, { k: "", n: 0, m: 0 });

function insertCases(app: App) {
  const db = createDbx(app);
  const ex = excluded(UP);
  return {
    defaultValues: pair(
      app,
      () => {
        db.insertInto(LOG).defaultValues().execute();
        return db.insertInto(LOG).defaultValues().execute() === undefined;
      },
      () => {
        exec(app, "INSERT INTO dml_log DEFAULT VALUES");
        exec(app, "INSERT INTO dml_log DEFAULT VALUES");
        return true;
      },
    ),
    expressionRows: pair(
      app,
      () =>
        db
          .insertInto(UP)
          .values([
            { k: "d", n: add(4, 1), m: 40 },
            { k: fn.upper("e"), n: 6, m: fn.length("abcde") },
          ])
          .execute(),
      () => exec(app, "INSERT INTO dml_up (k, n, m) VALUES ('d', 4 + 1, 40), (upper('e'), 6, length('abcde'))"),
    ),
    modes: (["abort", "fail", "ignore", "replace", "rollback"] as const).map((mode) =>
      pair(
        app,
        () => db.insertOr(mode, UP).values([{ k: "x", n: 9, m: 90 }, { k: "a", n: 8, m: 80 }]).execute(),
        () => exec(app, `INSERT OR ${mode.toUpperCase()} INTO dml_up (k, n, m) VALUES ('x', 9, 90), ('a', 8, 80)`),
      ),
    ),
    replace: pair(
      app,
      () => db.replaceInto(UP).values({ k: "b", n: 7, m: 30 }).execute(),
      () => exec(app, "REPLACE INTO dml_up (k, n, m) VALUES ('b', 7, 30)"),
    ),
    upsert: pair(
      app,
      () =>
        db
          .insertInto(UP)
          .values([
            { k: "a", n: 5, m: 11 },
            { k: "x", n: 7, m: 20 },
            { k: "c", n: 0, m: 31 },
            { k: "new", n: 1, m: 99 },
          ])
          .onConflict("m")
          .where(UP.m.gt(0))
          .doNothing()
          .onConflict("k")
          .doUpdate({ n: add(UP.n, ex.n), m: ex.m })
          .where(UP.n.lt(ex.n))
          .onConflict()
          .doNothing()
          .execute(),
      () =>
        exec(
          app,
          "INSERT INTO dml_up (k, n, m) VALUES ('a', 5, 11), ('x', 7, 20), ('c', 0, 31), ('new', 1, 99) ON CONFLICT (m) WHERE m > 0 DO NOTHING " +
            "ON CONFLICT (k) DO UPDATE SET n = n + excluded.n, m = excluded.m WHERE n < excluded.n ON CONFLICT DO NOTHING",
        ),
    ),
    upsertRow: pair(
      app,
      () =>
        db
          .insertInto(UP)
          .values([
            { k: "a", n: 5, m: 11 },
            { k: "new", n: 1, m: 99 },
          ])
          .onConflict("k")
          .doUpdateRow(["n", "m"], row(add(UP.n, ex.n), ex.m))
          .execute(),
      () =>
        exec(
          app,
          "INSERT INTO dml_up (k, n, m) VALUES ({:a}, {:b}, {:c}), ({:d}, {:e}, {:f}) ON CONFLICT (k) DO UPDATE SET (n, m) = (dml_up.n + excluded.n, excluded.m)",
          { a: "a", b: 5, c: 11, d: "new", e: 1, f: 99 },
        ),
    ),
    upsertSelect: pair(
      app,
      () =>
        db
          .insertInto(UP)
          .select(select(SRC.k, SRC.n, add(SRC.n, 100).as("m")).from(SRC))
          .onConflict("k")
          .doUpdate({ n: ex.n })
          .execute(),
      () => exec(app, "INSERT INTO dml_up (k, n, m) SELECT k, n, n + 100 FROM dml_src WHERE true ON CONFLICT (k) DO UPDATE SET n = excluded.n"),
    ),
    upsertAlias: pair(
      app,
      () => db.insertInto(U).values({ k: "a", n: 0, m: 0 }).onConflict("k").doUpdate({ n: add(U.n, 10) }).execute(),
      () => exec(app, "INSERT INTO dml_up AS u (k, n, m) VALUES ('a', 0, 0) ON CONFLICT (k) DO UPDATE SET n = u.n + 10"),
    ),
  };
}

function updateCases(app: App) {
  const db = createDbx(app);
  const d = select(SRC.k, SRC.n).from(SRC).where(SRC.n.gt(0)).as("d");
  const s2 = alias(SRC, "s2");
  return {
    from: pair(
      app,
      () => db.update(UP).from(d).set({ n: d.n }).where(d.k.eq(UP.k)).execute(),
      () => exec(app, "UPDATE dml_up SET n = d.n FROM (SELECT k, n FROM dml_src WHERE n > 0) d WHERE d.k = dml_up.k"),
    ),
    fromJoin: pair(
      app,
      () => db.update(UP).from(joinGroup(SRC).innerJoin(s2).on(s2.k.eq(SRC.k))).set({ m: add(s2.n, UP.m) }).where(SRC.k.eq(UP.k)).execute(),
      () => exec(app, "UPDATE dml_up SET m = s2.n + dml_up.m FROM (dml_src INNER JOIN dml_src s2 ON s2.k = dml_src.k) WHERE dml_src.k = dml_up.k"),
    ),
    orModes: (["abort", "fail", "ignore", "replace", "rollback"] as const).map((mode) =>
      pair(
        app,
        // m = 20 conflicts with b's UNIQUE m.
        () => db.updateOr(mode, UP).set({ m: 20 }).where(UP.k.in(["a", "c"])).execute(),
        () => exec(app, `UPDATE OR ${mode.toUpperCase()} dml_up SET m = {:m} WHERE k IN ({:a}, {:c})`, { m: 20, a: "a", c: "c" }),
      ),
    ),
    setRow: pair(
      app,
      () => {
        db.update(UP).setRow(["n", "m"], row(100, add(UP.m, 1))).where(UP.k.eq("a")).execute();
        db.update(UP).setRow(["n", "m"], select(SRC.n, add(SRC.n, 1000).as("m")).from(SRC).where(SRC.k.eq(UP.k))).where(UP.k.eq("b")).execute();
      },
      () => {
        exec(app, "UPDATE dml_up SET (n, m) = (100, m + 1) WHERE k = 'a'");
        exec(app, "UPDATE dml_up SET (n, m) = (SELECT n, n + 1000 FROM dml_src WHERE dml_src.k = dml_up.k) WHERE k = 'b'");
      },
    ),
    aliasHint: pair(
      app,
      () => {
        db.update(U).set({ m: add(U.m, 5) }).indexedBy("dml_up_n").where(U.n.gte(2)).execute();
        db.deleteFrom(UP).notIndexed().where(UP.n.eq(3)).execute();
      },
      () => {
        exec(app, "UPDATE dml_up AS u INDEXED BY dml_up_n SET m = u.m + 5 WHERE u.n >= 2");
        exec(app, "DELETE FROM dml_up NOT INDEXED WHERE n = 3");
      },
    ),
    allRows: pair(
      app,
      () => {
        db.update(UP).set({ n: 0 }).allRows().execute();
        db.deleteFrom(LOG).allRows().execute();
      },
      () => {
        exec(app, "UPDATE dml_up SET n = 0");
        exec(app, "DELETE FROM dml_log");
      },
    ),
    deleteAll: pair(
      app,
      () => db.deleteFrom(UP).allRows().execute(),
      () => exec(app, "DELETE FROM dml_up"),
    ),
  };
}

function withCases(app: App) {
  const db = createDbx(app);
  const gone = cte("gone", select(SRC.k).from(SRC).where(SRC.n.lt(0)));
  const r = recursiveCte("r", select(value(1).as("n")), (self) => select(add(self.n, 1).as("n")).from(self).where(self.n.lt(3)));
  return {
    delete: pair(
      app,
      () => db.withCtes(gone).deleteFrom(UP).where(UP.k.in(select(gone.k).from(gone))).execute(),
      () => exec(app, "WITH gone AS (SELECT k FROM dml_src WHERE n < 0) DELETE FROM dml_up WHERE k IN (SELECT k FROM gone)"),
    ),
    update: pair(
      app,
      () => db.withCtes(gone).update(UP).set({ n: -1 }).where(UP.k.in(select(gone.k).from(gone))).execute(),
      () => exec(app, "WITH gone AS (SELECT k FROM dml_src WHERE n < 0) UPDATE dml_up SET n = -1 WHERE k IN (SELECT k FROM gone)"),
    ),
    insertRecursive: pair(
      app,
      () => db.withCtes(r).insertInto(LOG).select(select(r.n).from(r)).execute(),
      () => exec(app, "WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 3) INSERT INTO dml_log (n) SELECT n FROM r"),
    ),
    updateRecursive: pair(
      app,
      () => db.withCtes(r).update(UP).set({ m: 0 }).where(UP.n.in(select(r.n).from(r).where(r.n.gt(2)))).execute(),
      () => exec(app, "WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 3) UPDATE dml_up SET m = 0 WHERE n IN (SELECT n FROM r WHERE n > 2)"),
    ),
    deleteRecursive: pair(
      app,
      () => db.withCtes(r).deleteFrom(UP).where(UP.n.in(select(r.n).from(r))).execute(),
      () => exec(app, "WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 3) DELETE FROM dml_up WHERE n IN (SELECT n FROM r)"),
    ),
  };
}

function returningCases(app: App) {
  const db = createDbx(app);
  const ex = excluded(UP);
  return {
    insert: pair(
      app,
      () => db.insertInto(UP).values([{ k: "d", n: 4, m: 40 }, { k: "e", n: 5, m: 50 }]).returning(UP.k, add(UP.n, 1).as("next")).fetch(),
      () => rawRows(app, "INSERT INTO dml_up (k, n, m) VALUES ('d', 4, 40), ('e', 5, 50) RETURNING k, n + 1 AS next", {}, { k: "", next: -0 }),
    ),
    update: pair(
      app,
      () => db.update(UP).set({ n: add(UP.n, 10) }).where(UP.k.ne("b")).returning(star()).fetch(),
      () => upRows(app, "UPDATE dml_up SET n = n + 10 WHERE k <> 'b' RETURNING *"),
    ),
    delete: pair(
      app,
      () => {
        const deleted = db.deleteFrom(U).where(U.k.eq("c")).returning(U.n.as("old"), cast(U.k, "BLOB").as("b")).fetchOne();
        return { old: deleted.old, bytes: deleted.b instanceof Uint8Array, b: Array.from(deleted.b) };
      },
      () => {
        const deleted = rawRows(app, "DELETE FROM dml_up AS u WHERE u.k = 'c' RETURNING n AS old, hex(CAST(k AS BLOB)) AS b", {}, { old: -0, b: "" })[0] as Params;
        return { old: deleted["old"], bytes: true, b: [parseInt(deleted["b"] as string, 16)] };
      },
    ),
    upsert: pair(
      app,
      () => db.insertInto(UP).values([{ k: "a", n: 9, m: 10 }, { k: "q", n: 1, m: 70 }]).onConflict("k").doUpdate({ n: ex.n }).returning(UP.k, UP.n).fetch(),
      () => rawRows(app, "INSERT INTO dml_up (k, n, m) VALUES ('a', 9, 10), ('q', 1, 70) ON CONFLICT (k) DO UPDATE SET n = excluded.n RETURNING k, n", {}, { k: "", n: -0 }),
    ),
    fetchFirst: pair(
      app,
      () => db.deleteFrom(UP).where(UP.n.gt(100)).returning(UP.k).fetchFirst(),
      () => rawRows(app, "DELETE FROM dml_up WHERE n > 100 RETURNING k", {}, { k: "" })[0] ?? null,
    ),
  };
}

function guardCases(app: App) {
  const db = createDbx(app);
  const blocked = (body: () => unknown) => {
    reset(app);
    const outcome = attempt(body);
    return { outcome, state: state(app) };
  };
  return {
    before: (reset(app), state(app)),
    noWhere: blocked(() => db.update(UP).set({ n: 0 }).where(UP.k.notIn([])).execute()),
    alwaysTrue: blocked(() => db.deleteFrom(UP).where(UP.k.in([]).not()).execute()),
    fromNoWhere: blocked(() => db.update(UP).from(SRC).set({ n: SRC.n }).execute()),
    replaceAuth: blocked(() => db.replaceInto(USERS).values({ id: "x", name: "n" }).execute()),
    upsertAuth: blocked(() => db.insertInto(USERS).values({ id: "x", name: "n" }).onConflict("id").doUpdate({ name: "y" }).execute()),
    orReplaceAuth: blocked(() => db.insertOr("replace", USERS).values({ id: "x" }).execute()),
    users: rawRows(app, "SELECT COUNT(*) AS n FROM users", {}, { n: 0 })[0],
  };
}

/** Writes through inSchema("main", ...): the same statements and guards as the unqualified table. */
function schemaCases(app: App) {
  const db = createDbx(app);
  const up = inSchema("main", UP);
  const ex = excluded(UP);
  /** dml_up declared as an ordinary base collection, qualified. */
  const base = inSchema("main", collection("dml_up", "base", { k: f.text({ required: true }), n: f.number(), m: f.number() }));
  const users = inSchema("main", USERS);
  return {
    insert: pair(
      app,
      () => db.insertInto(up).values([{ k: "a", n: 5, m: 11 }, { k: "x", n: 7, m: 70 }]).onConflict("k").doUpdate({ n: add(up.n, ex.n) }).execute(),
      () => exec(app, "INSERT INTO main.dml_up (k, n, m) VALUES ({:a}, {:b}, {:c}), ({:d}, {:e}, {:f}) ON CONFLICT (k) DO UPDATE SET n = main.dml_up.n + excluded.n", { a: "a", b: 5, c: 11, d: "x", e: 7, f: 70 }),
    ),
    update: pair(
      app,
      () => db.update(up).set({ n: add(up.n, 10) }).where(up.k.in(["a", "c"])).execute(),
      () => exec(app, "UPDATE main.dml_up SET n = main.dml_up.n + {:a} WHERE main.dml_up.k IN ({:b}, {:c})", { a: 10, b: "a", c: "c" }),
    ),
    deleteReturning: pair(
      app,
      () => db.deleteFrom(up).where(up.n.gte(2)).returning(up.k, up.n).fetch(),
      () => rawRows(app, "DELETE FROM main.dml_up WHERE main.dml_up.n >= {:a} RETURNING dml_up.k AS k, dml_up.n AS n", { a: 2 }, { k: "", n: 0 }),
    ),
    baseCollection: pair(
      app,
      () => db.update(base).set({ m: 99 }).where(base.k.eq("b")).execute(),
      () => exec(app, "UPDATE main.dml_up SET m = {:a} WHERE main.dml_up.k = {:b}", { a: 99, b: "b" }),
    ),
    noWhere: pair(
      app,
      () => db.update(up).set({ n: 0 }).execute(),
      () => db.update(UP).set({ n: 0 }).execute(),
    ),
    allRows: pair(
      app,
      () => db.deleteFrom(up).allRows().execute(),
      () => exec(app, "DELETE FROM main.dml_up"),
    ),
    authBlocked: attempt(() => db.update(users).set({ name: "n" }).where(users.id.eq("none")).execute()),
    authAllowed: pair(
      app,
      () => db.update(users).set({ name: "n" }).where(users.id.eq("none")).allowProtectedTable().execute(),
      () => exec(app, "UPDATE main.users SET name = {:a} WHERE main.users.id = {:b}", { a: "n", b: "none" }),
    ),
  };
}

/** One INSERT over the bound-parameter limit fails as a whole; at the limit it writes every row in one statement. */
function limitCases(app: App) {
  const db = createDbx(app);
  const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ v: i }));
  const count = () => rawRows(app, "SELECT COUNT(*) AS n FROM dml_big", {}, { n: 0 })[0];
  reset(app);
  const over = attempt(() => db.insertInto(BIG).values(rows(32767)).execute());
  const afterOver = count();
  const at = attempt(() => db.insertInto(BIG).values(rows(32766)).execute());
  return { over, afterOver, at, afterAt: count() };
}

function cases(app: App, name: string): unknown {
  switch (name) {
    case "setup":
      for (const sql of SETUP) exec(app, sql);
      reset(app);
      return rawRows(app, "SELECT COUNT(*) AS n FROM dml_up", {}, { n: 0 })[0];
    case "insert":
      return insertCases(app);
    case "update":
      return updateCases(app);
    case "with":
      return withCases(app);
    case "returning":
      return returningCases(app);
    case "guards":
      return guardCases(app);
    case "limit":
      return limitCases(app);
    case "schema":
      return schemaCases(app);
    default:
      return { error: `unknown case ${name}` };
  }
}

export function run(app: App, name: string): unknown {
  try {
    return cases(app, name);
  } catch (error) {
    return { error: String(error) };
  }
}
