import probeFile from "../../sqlite-coverage/probes.json";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: <T>(model: T) => ArrayLike<T>;
declare const Record: new () => unknown;

interface RawQuery {
  bind(params: Record<string, unknown>): { all(rows: unknown): void };
}

interface SelectQuery {
  from(table: string): SelectQuery;
  andWhere(expression: unknown): SelectQuery;
  limit(count: number): SelectQuery;
  all(rows: unknown): void;
}

interface ProbeDb {
  newQuery(sql: string): RawQuery;
  select(...columns: string[]): SelectQuery;
}

interface ProbeApp {
  db(): ProbeDb;
  recordQuery(collection: string): SelectQuery;
  runInTransaction(fn: (txApp: ProbeApp) => void): void;
}

interface ProbeDbx {
  exp(sql: string): unknown;
}

type AccessPath = "newQuery" | "recordQuery" | "dbx" | "trigger";

interface Probe {
  id: string;
  path: AccessPath;
  sql: string;
  /** dbx parameters for {:name} placeholders, the binding pb-query uses on app.db().newQuery(). */
  bind?: Record<string, unknown>;
  setup?: string[];
  inTransaction?: boolean;
}

type Outcome = { ok: true } | { ok: false; error: string };

export type ProbeOutcome = Outcome & { path: AccessPath; newQuery?: Outcome; transaction?: Outcome };

const probes = probeFile.probes as Probe[];

/** Collection every recordQuery probe reads: it exists on every PocketBase instance. */
const RECORD_COLLECTION = "_superusers";
/** Fixture table of probes.json that dbx-builder probes filter and trigger probes fire on. */
const DBX_TABLE = "pq_t";
const TRIGGER_TABLE = "pq_trigger_src";

function attempt(fn: () => void): Outcome {
  try {
    fn();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

const rows = () => arrayOf(new DynamicModel({ pq: "" }));

function run(db: ProbeDb, sql: string, params: Record<string, unknown> = {}): void {
  db.newQuery(sql).bind(params).all(rows());
}

function viaPath(app: ProbeApp, dbx: ProbeDbx, probe: Probe, index: number): Outcome {
  const db = app.db();
  switch (probe.path) {
    case "newQuery":
      return attempt(() => run(db, probe.sql, probe.bind));
    case "recordQuery":
      return attempt(() => app.recordQuery(RECORD_COLLECTION).andWhere(dbx.exp(probe.sql)).limit(1).all(arrayOf(new Record())));
    case "dbx":
      return attempt(() => db.select("*").from(DBX_TABLE).andWhere(dbx.exp(probe.sql)).all(rows()));
    case "trigger": {
      const trigger = `pq_probe_trigger_${index}`;
      const outcome = attempt(() => {
        run(db, `CREATE TRIGGER ${trigger} BEFORE INSERT ON ${TRIGGER_TABLE} BEGIN ${probe.sql}; END`);
        run(db, `INSERT INTO ${TRIGGER_TABLE} (v) VALUES (${index})`);
      });
      attempt(() => run(db, `DROP TRIGGER IF EXISTS ${trigger}`));
      return outcome;
    }
  }
}

/** The same construct as plain SQL on app.db().newQuery(), so an engine failure is told apart from an access-path rejection. */
function asNewQuery(probe: Probe): string {
  switch (probe.path) {
    case "recordQuery":
      return `SELECT * FROM ${RECORD_COLLECTION} WHERE ${probe.sql}`;
    case "dbx":
      return `SELECT * FROM ${DBX_TABLE} WHERE ${probe.sql}`;
    default:
      return probe.sql;
  }
}

function runProbe(app: ProbeApp, dbx: ProbeDbx, probe: Probe, index: number): ProbeOutcome {
  if (probe.inTransaction) {
    let statement: Outcome = { ok: false, error: "not run" };
    const transaction = attempt(() =>
      app.runInTransaction((txApp) => {
        const setup = attempt(() => (probe.setup ?? []).forEach((sql) => run(txApp.db(), sql)));
        statement = setup.ok ? viaPath(txApp, dbx, probe, index) : { ok: false, error: `setup: ${setup.error}` };
      }),
    );
    return { path: probe.path, ...statement, transaction };
  }
  const setup = attempt(() => (probe.setup ?? []).forEach((sql) => run(app.db(), sql)));
  if (!setup.ok) return { path: probe.path, ok: false, error: `setup: ${setup.error}` };
  const outcome: ProbeOutcome = { path: probe.path, ...viaPath(app, dbx, probe, index) };
  if (outcome.ok || probe.path === "newQuery") return outcome;
  return { ...outcome, newQuery: attempt(() => run(app.db(), asNewQuery(probe), probe.bind)) };
}

const MODULES_SQL = "SELECT json_group_array(name) AS modules FROM (SELECT name FROM pragma_module_list ORDER BY name)";

/**
 * pragma_module_list: SQLite registers a pragma_* eponymous module on a connection when a statement first names it, so
 * the list depends on that connection's history. One transaction pins one connection; EXPLAIN prepares every pragma
 * table without running it, which registers its module, and the list then holds every module the binary provides.
 */
function listModules(app: ProbeApp, pragmas: string[]): string[] {
  let modules = "[]";
  app.runInTransaction((txApp) => {
    for (const name of pragmas) attempt(() => run(txApp.db(), `EXPLAIN SELECT 1 FROM pragma_${name}`));
    const rows = arrayOf(new DynamicModel({ modules: "" }));
    txApp.db().newQuery(MODULES_SQL).all(rows);
    modules = (rows[0] as Record<string, string>).modules;
  });
  return JSON.parse(modules) as string[];
}

const LISTS_SQL = `SELECT
  sqlite_version() AS sqliteVersion,
  sqlite_source_id() AS sourceId,
  (SELECT json_group_array(compile_options) FROM (SELECT compile_options FROM pragma_compile_options ORDER BY compile_options)) AS compileOptions,
  (SELECT json_group_array(json_object('name', name, 'narg', narg, 'type', type)) FROM (SELECT DISTINCT name, narg, type FROM pragma_function_list ORDER BY name, narg, type)) AS functions,
  (SELECT json_group_array(name) FROM (SELECT name FROM pragma_pragma_list ORDER BY name)) AS pragmas,
  (SELECT json_group_array(name) FROM (SELECT name FROM pragma_collation_list ORDER BY name)) AS collations`;

export function probe(app: ProbeApp, dbx: ProbeDbx): unknown {
  try {
    const listRows = arrayOf(
      new DynamicModel({ sqliteVersion: "", sourceId: "", compileOptions: "", functions: "", modules: "", pragmas: "", collations: "" }),
    );
    app.db().newQuery(LISTS_SQL).all(listRows);
    const lists = listRows[0] as Record<string, string>;
    const pragmas = JSON.parse(lists.pragmas ?? "[]") as string[];
    const modules = listModules(app, pragmas);
    for (const sql of probeFile.fixtures) run(app.db(), sql);
    const outcomes: Record<string, ProbeOutcome> = {};
    probes.forEach((entry, index) => {
      outcomes[entry.id] = runProbe(app, dbx, entry, index);
    });
    return {
      sqliteVersion: lists.sqliteVersion,
      sourceId: lists.sourceId,
      compileOptions: JSON.parse(lists.compileOptions ?? "[]"),
      functions: JSON.parse(lists.functions ?? "[]"),
      modules,
      pragmas,
      collations: JSON.parse(lists.collations ?? "[]"),
      probes: outcomes,
    };
  } catch (error) {
    return { error: String(error) };
  }
}
