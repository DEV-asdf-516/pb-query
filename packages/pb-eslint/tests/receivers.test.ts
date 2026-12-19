import { join } from "node:path";
import layerBoundaries from "../src/rules/layer-boundaries.js";
import noGlobalAppInTransaction from "../src/rules/no-global-app-in-transaction.js";
import noQueryInLoop from "../src/rules/no-query-in-loop.js";
import noUnboundedQuery from "../src/rules/no-unbounded-query.js";
import noUnsafeBulkWrite from "../src/rules/no-unsafe-bulk-write.js";
import noUnsafeQueryInterpolation from "../src/rules/no-unsafe-query-interpolation.js";
import preferQueryBuilder from "../src/rules/prefer-query-builder.js";
import preferTypedFields from "../src/rules/prefer-typed-fields.js";
import { asRule, jsvmTester, pbQuerySourceFile, pbQuerySourceTester, pbQueryTypedFile, pbQueryTypedTester, plainTester, typedFile, typedTester } from "./rule-tester.js";

// Receivers passed as function parameters (L1): recognized only through settings or pb-query types, never by default.
const names = { "pb-eslint": { appParams: ["app"], dbxParams: ["dbx"], dbParams: ["query"] } };
const types = { "pb-eslint": { appTypes: ["App"], dbxTypes: ["Dbx"], dbTypes: ["Builder"] } };
const wrapper = { "pb-eslint": { transactionWrappers: [{ name: "withTx", callbackArg: 1 }] } };
const typeDecls = "type App = { findRecordById(c: string, id: string): unknown }; type Dbx = { exp(sql: string): unknown }; type Builder = { all(rows: unknown): void; newQuery(sql: string): Builder };";
const pbqTypes = 'import type { JsvmApp, JsvmDb, JsvmDbx } from "pb-query/jsvm";';

jsvmTester.run("no-query-in-loop (parameter receivers and pb-query adapters)", asRule(noQueryInLoop), {
  valid: [
    // Nothing is configured by default.
    "function load(app, ids) { for (const id of ids) { app.findRecordById(POSTS, id); } }",
    // A shadowing local and an unrelated same-named object are not receivers.
    { code: "function load(app, ids) { for (const id of ids) { const app = repo; app.findRecordById(POSTS, id); } }", settings: names },
    { code: "const app = makeRepo(); for (const id of ids) { app.findRecordById(POSTS, id); }", settings: names },
    { code: "function load(other, ids) { for (const id of ids) { other.findRecordById(POSTS, id); } }", settings: names },
    // A wrapper callback at another argument index is not the configured one.
    { code: "withTx((tx) => { for (const id of ids) { tx.findRecordById(POSTS, id); } }, app);", settings: wrapper },
    // A same-named createRecords from an unrelated module.
    'import { createRecords } from "./records.js"; const r = createRecords(pb); for (const id of ids) { r.from(POSTS).getOne(id); }',
    // Building a pb-query query is not running it; dbx-adapter update() only starts a builder.
    'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app); for (const id of ids) { db.select(POSTS.id).from(POSTS); }',
    {
      code: 'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app); for (const id of ids) { db.update(POSTS).set({ n: 1 }).where(POSTS.id.eq(id)); }',
      options: [{ includeWrites: true }],
    },
  ],
  invalid: [
    {
      code: "function load(app, ids) { for (const id of ids) { app.findRecordById(POSTS, id); } }",
      settings: names,
      errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }],
    },
    {
      // A const alias of the parameter.
      code: "function load(app, ids) { const a = app; ids.forEach((id) => a.findRecordById(POSTS, id)); }",
      settings: names,
      errors: [{ messageId: "queryInLoop" }],
    },
    {
      code: "withTx(app, (tx) => { for (const id of ids) { tx.findRecordById(POSTS, id); } });",
      settings: wrapper,
      errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }],
    },
    {
      // Chains from db() of a parameter app and a query builder parameter.
      code: 'function load(app, query, ids) { for (const id of ids) { app.db().select("id").from(POSTS).all(rows); query.all(rows); } }',
      settings: names,
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }, { messageId: "queryInLoop", data: { method: "all" } }],
    },
    {
      code: 'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app); for (const id of ids) { db.select(POSTS.id).from(POSTS).where(POSTS.id.eq(id)).fetchOne(); }',
      errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }],
    },
    {
      code: 'import { createRecords } from "pb-query/sdk"; const records = createRecords(pb); for (const id of ids) { await records.select(POSTS.id).from(POSTS).getOne(id); }',
      errors: [{ messageId: "queryInLoop", data: { method: "getOne" } }],
    },
    {
      code: 'import { createRecordSql as sqlRecords } from "pb-query/jsvm"; const q = sqlRecords(app, dbx).from(POSTS); ids.map((id) => q.where(POSTS.id.eq(id)).fetch());',
      errors: [{ messageId: "queryInLoop", data: { method: "fetch" } }],
    },
    {
      code:
        'import { createRecords as records, createDbx } from "pb-query/jsvm"; const db = createDbx(app); ' +
        "for (const item of items) { records(app).create(POSTS, item); db.update(POSTS).set(item).where(POSTS.id.eq(item.id)).execute(); }",
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "create" } }, { messageId: "writeInLoop", data: { method: "execute" } }],
    },
  ],
});

typedTester.run("no-query-in-loop (settings types and type information)", asRule(noQueryInLoop), {
  valid: [
    // With type information, a parameter name alone does not make a receiver.
    { filename: typedFile, code: "type Repo = { findRecordById(c: string, id: string): unknown }; function f(app: Repo, ids: string[]) { for (const id of ids) app.findRecordById('p', id); }", settings: names },
    // A same-named type that is not pb-query's.
    { filename: typedFile, code: "interface JsvmApp { findRecordById(c: string, id: string): unknown } function f(app: JsvmApp, ids: string[]) { for (const id of ids) app.findRecordById('p', id); }" },
  ],
  invalid: [
    {
      filename: typedFile,
      code: `${typeDecls} function f(app: App, db: Builder, ids: string[]) { for (const id of ids) { app.findRecordById("p", id); db.all([]); } }`,
      settings: types,
      errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }, { messageId: "queryInLoop", data: { method: "all" } }],
    },
  ],
});

pbQueryTypedTester.run("no-query-in-loop (pb-query/jsvm types)", asRule(noQueryInLoop), {
  valid: [],
  invalid: [
    {
      filename: pbQueryTypedFile,
      code: `${pbqTypes} function f(app: JsvmApp, b: JsvmDb, ids: string[]) { const tx = app; for (const id of ids) { tx.findRecordById("p", id); b.newQuery("SELECT 1").all([]); } }`,
      errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }, { messageId: "queryInLoop", data: { method: "all" } }],
    },
  ],
});

// The real pb-query/jsvm types: every adapter app type is an app receiver, and JsvmApp is accepted by every adapter.
pbQuerySourceTester.run("no-query-in-loop (public pb-query types)", asRule(noQueryInLoop), {
  valid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmRecordQuery } from "pb-query/jsvm"; interface JsvmRecordSqlApp { recordQuery(c: string): JsvmRecordQuery } function f(app: JsvmRecordSqlApp, ids: string[]) { for (const id of ids) app.recordQuery(id).all([]); }',
    },
  ],
  invalid: [
    ...["JsvmApp", "JsvmRecordSqlApp"].map((type) => ({
      filename: pbQuerySourceFile,
      code: `import type { ${type} } from "pb-query/jsvm"; function f(app: ${type}, ids: string[]) { for (const id of ids) app.recordQuery(id).all([]); }`,
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }],
    })),
    ...["JsvmApp", "JsvmDbApp"].map((type) => ({
      filename: pbQuerySourceFile,
      code: `import type { ${type} } from "pb-query/jsvm"; function f(app: ${type}, ids: string[]) { for (const id of ids) app.db().newQuery(id).all([]); }`,
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }],
    })),
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmRecordsApp } from "pb-query/jsvm"; function f(app: JsvmRecordsApp, ids: string[]) { for (const id of ids) app.findRecordById("p", id); }',
      errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }],
    },
  ],
});

pbQuerySourceTester.run("no-unsafe-query-interpolation (public pb-query types)", asRule(noUnsafeQueryInterpolation), {
  valid: [],
  invalid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmRecordSqlApp } from "pb-query/jsvm"; function f(app: JsvmRecordSqlApp, name: string) { app.recordQuery("p").orderBy(name); }',
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
  ],
});

jsvmTester.run("no-unsafe-query-interpolation (parameter receivers)", asRule(noUnsafeQueryInterpolation), {
  valid: [
    "function f(dbx, name) { return dbx.exp(`title = '${name}'`); }",
    { code: "function f(dbx, name) { return dbx.exp('title = {:name}', { name }); }", settings: names },
  ],
  invalid: [
    {
      code: "function f(dbx, query, name) { dbx.exp(`title = '${name}'`); query.newQuery('SELECT 1 WHERE x = ' + name); }",
      settings: names,
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }, { messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
  ],
});

typedTester.run("no-unsafe-query-interpolation (settings types)", asRule(noUnsafeQueryInterpolation), {
  valid: [],
  invalid: [
    {
      filename: typedFile,
      code: `${typeDecls} function f(d: Dbx, name: string) { d.exp(\`title = '\${name}'\`); }`,
      settings: types,
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
  ],
});

pbQueryTypedTester.run("no-unsafe-query-interpolation (pb-query/jsvm types)", asRule(noUnsafeQueryInterpolation), {
  valid: [],
  invalid: [
    {
      filename: pbQueryTypedFile,
      code: `${pbqTypes} function f(d: JsvmDbx, name: string) { const e = d; e.exp(\`title = '\${name}'\`); }`,
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
  ],
});

jsvmTester.run("no-unbounded-query (pb-query and parameter receivers)", asRule(noUnboundedQuery), {
  valid: [
    'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app); db.select(POSTS.id).from(POSTS).limit(20).fetch();',
    'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app); const q = db.select(POSTS.id).from(POSTS); q.fetchFirst(); q.limit(5).fetch();',
    'import { createDbx } from "./db.js"; createDbx(app).select(POSTS.id).from(POSTS).fetch();',
    { code: 'function f(query) { query.select("id").from("posts").limit(10).all(rows); }', settings: names },
  ],
  invalid: [
    {
      code: 'import { createDbx } from "pb-query/jsvm"; createDbx(app).select(POSTS.id).from(POSTS).where(POSTS.score.gt(1)).fetch();',
      errors: [{ messageId: "pbQuerySelectWithoutLimit" }],
    },
    {
      // pb-query builders are immutable: a limit() on another reference does not bound this one.
      code: 'import { createDbx } from "pb-query/jsvm"; const q = createDbx(app).select(POSTS.id).from(POSTS); q.limit(5); q.fetch();',
      errors: [{ messageId: "pbQuerySelectWithoutLimit" }],
    },
    { code: 'function f(query) { query.select("id").from("posts").all(rows); }', settings: names, errors: [{ messageId: "selectWithoutLimit" }] },
  ],
});

jsvmTester.run("no-unsafe-bulk-write (parameter receivers)", asRule(noUnsafeBulkWrite), {
  valid: [{ code: "function f(query) { query.delete(POSTS, $dbx.hashExp({ id })).execute(); }", settings: names }],
  invalid: [
    { code: "function f(query) { query.delete(POSTS, null).execute(); }", settings: names, errors: [{ messageId: "emptyCondition" }] },
    { code: "function f(app) { app.db().update(POSTS, { n: 1 }, {}).execute(); }", settings: names, errors: [{ messageId: "emptyCondition" }] },
  ],
});

jsvmTester.run("prefer-typed-fields (parameter receivers)", asRule(preferTypedFields), {
  valid: ['function f(app) { app.findRecordById("posts", id); }', { code: 'function f(repo) { repo.findRecordById("posts", id); }', settings: names }],
  invalid: [
    {
      code: 'withTx(app, (tx) => tx.findRecordById("posts", id)); function f(app) { app.recordQuery("posts"); }',
      settings: { "pb-eslint": { ...names["pb-eslint"], ...wrapper["pb-eslint"] } },
      errors: [{ messageId: "literalName", data: { name: "posts" } }, { messageId: "literalName", data: { name: "posts" } }],
    },
  ],
});

jsvmTester.run("prefer-query-builder (parameter receivers)", asRule(preferQueryBuilder), {
  valid: ['function f(query) { query.newQuery("SELECT id FROM posts"); }'],
  invalid: [
    { code: 'function f(query, app) { query.newQuery("SELECT id FROM posts"); app.db().newQuery("SELECT 1"); }', settings: names, errors: [{ messageId: "preferBuilder" }, { messageId: "preferBuilder" }] },
  ],
});

const file = (path: string) => join(process.cwd(), path);
const layers = [
  { name: "ui", files: ["app/ui/**"] },
  { name: "data", files: ["app/data/**"] },
];
const layerOptions = [{ layers, allow: [{ from: "ui", to: ["data"] }], dbAccess: ["data"] }];

plainTester.run("layer-boundaries dbAccess (parameter receivers and pb-query adapters)", asRule(layerBoundaries), {
  valid: [
    { filename: file("app/data/posts.js"), code: 'import { createDbx } from "pb-query/jsvm"; createDbx(app).select(POSTS.id).from(POSTS).fetch();', options: layerOptions },
    // Building a query touches nothing.
    {
      filename: file("app/ui/page.js"),
      code: 'import { createRecords } from "pb-query/sdk"; import { createDbx } from "pb-query/jsvm"; createRecords(pb).from(POSTS).where(POSTS.id.eq(id)); createDbx(app).select(POSTS.id).from(POSTS);',
      options: layerOptions,
    },
    { filename: file("app/data/posts.js"), code: 'import { createRecords } from "pb-query/sdk"; createRecords(pb).from(POSTS).getOne(id);', options: layerOptions },
    // An unrelated createRecords is not the pb-query SDK adapter.
    { filename: file("app/ui/page.js"), code: 'import { createRecords } from "./lib.js"; createRecords(pb).from(POSTS).getOne(id);', options: layerOptions },
    { filename: file("app/ui/page.js"), code: "function f(app) { app.findRecordById(POSTS, id); }", options: layerOptions },
  ],
  invalid: [
    {
      filename: file("app/ui/page.js"),
      code:
        'import { createDbx, createRecords } from "pb-query/jsvm"; const db = createDbx(app); db.select(POSTS.id).from(POSTS).fetchOne(); ' +
        "createRecords(app).delete(POSTS, id); function f(app) { app.findRecordById(POSTS, id); }",
      options: layerOptions,
      settings: names,
      errors: [
        { messageId: "dbAccess", data: { layer: "ui", method: "fetchOne", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "delete", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "findRecordById", allowed: "data" } },
      ],
    },
    {
      filename: file("app/ui/page.js"),
      code:
        'import { createRecords } from "pb-query/sdk"; const records = createRecords(pb); records.from(POSTS).getOne(id); records.from(POSTS).fetchPage(1, 20); ' +
        "records.from(POSTS).fetchFirst(); records.create(POSTS, { title: t }); records.update(POSTS, id, { title: t }); records.delete(POSTS, id);",
      options: layerOptions,
      errors: [
        { messageId: "dbAccess", data: { layer: "ui", method: "getOne", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "fetchPage", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "fetchFirst", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "create", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "update", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "ui", method: "delete", allowed: "data" } },
      ],
    },
  ],
});

const ctxImport = 'import { createContext } from "pb-query/jsvm"; ';

jsvmTester.run("no-query-in-loop (pb-query createContext)", asRule(noQueryInLoop), {
  valid: [
    `${ctxImport}const ctx = createContext(app); for (const id of ids) { ctx.db.select(POSTS.id).from(POSTS); }`,
    'import { createContext } from "./context.js"; const ctx = createContext(app); for (const id of ids) { ctx.records.delete(POSTS, id); ctx.db.select(POSTS.id).from(POSTS).fetchOne(); }',
    // Only db and records are adapters, and an untyped parameter named ctx is not a context.
    `${ctxImport}const ctx = createContext(app); for (const id of ids) { ctx.constructor.fetch(id); ctx.other.fetch(id); }`,
    "function f(ctx, ids) { for (const id of ids) { ctx.db.select(POSTS.id).from(POSTS).fetchOne(); } }",
  ],
  invalid: [
    {
      code: `${ctxImport}const ctx = createContext(app); const same = ctx; for (const id of ids) { same.db.select(POSTS.id).from(POSTS).fetchOne(); ctx.records.from(POSTS).where(POSTS.id.eq(id)).fetchFirst(); }`,
      errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }, { messageId: "queryInLoop", data: { method: "fetchFirst" } }],
    },
    {
      code: `${ctxImport}const { db: sql, records } = createContext(app); for (const id of ids) { sql.deleteFrom(POSTS).where(POSTS.id.eq(id)).execute(); records.delete(POSTS, id); }`,
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "execute" } }, { messageId: "writeInLoop", data: { method: "delete" } }],
    },
    {
      code: `${ctxImport}const { "db": sql, ["records"]: rows } = createContext(app); for (const id of ids) { sql.select(POSTS.id).from(POSTS).fetchOne(); rows.from(POSTS).fetchFirst(); }`,
      errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }, { messageId: "queryInLoop", data: { method: "fetchFirst" } }],
    },
    {
      code: `${ctxImport}const db = createContext(app).db; for (const id of ids) { db.select(POSTS.id).from(POSTS).fetchOne(); }`,
      errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }],
    },
  ],
});

// A context is made to be passed on: with type information a JsvmContext parameter is recognised.
pbQuerySourceTester.run("no-query-in-loop (JsvmContext parameters)", asRule(noQueryInLoop), {
  valid: [
    {
      filename: pbQuerySourceFile,
      code: "interface JsvmContext { db: { fetch(id: string): void } } function f(ctx: JsvmContext, ids: string[]) { for (const id of ids) ctx.db.fetch(id); }",
    },
  ],
  invalid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmContext } from "pb-query/jsvm"; declare const POSTS: never; function f(ctx: JsvmContext, ids: string[]) { const { records } = ctx; for (const id of ids) { ctx.db.select().from(POSTS).fetchOne(); records.from(POSTS).fetchFirst(); } }',
      errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }, { messageId: "queryInLoop", data: { method: "fetchFirst" } }],
    },
  ],
});

jsvmTester.run("no-unbounded-query (pb-query createContext)", asRule(noUnboundedQuery), {
  valid: [`${ctxImport}const ctx = createContext(app); ctx.db.select(POSTS.id).from(POSTS).limit(20).fetch();`],
  invalid: [
    { code: `${ctxImport}const ctx = createContext(app); ctx.records.from(POSTS).fetchAll();`, errors: [{ messageId: "recordsWithoutLimit", data: { method: "fetchAll" } }] },
    { code: `${ctxImport}const ctx = createContext(app); ctx.db.select(POSTS.id).from(POSTS).fetch();`, errors: [{ messageId: "pbQuerySelectWithoutLimit" }] },
    { code: `${ctxImport}const { db } = createContext(app); db.select(POSTS.id).from(POSTS).fetch();`, errors: [{ messageId: "pbQuerySelectWithoutLimit" }] },
  ],
});

const ctxTypes = 'import type { JsvmContext } from "pb-query/jsvm"; declare const POSTS: never; ';
const destructuredParams = [
  ["a declaration", "function f({ db, records }: JsvmContext, ids: string[]) { BODY }"],
  ["renamed and string keys", 'const f = ({ db: sql, "records": rows }: JsvmContext, ids: string[]) => { const db = sql; const records = rows; BODY };'],
  ["a default value", "declare const shared: JsvmContext; function f({ db, records }: JsvmContext = shared, ids: string[] = []) { BODY }"],
  ["a nested pattern", "function f({ ctx: { db, records } }: { ctx: JsvmContext }, ids: string[]) { BODY }"],
  ["a contextual type", "declare function handler(run: (ctx: JsvmContext, ids: string[]) => void): void; handler(({ db, records }, ids) => { BODY });"],
] as const;
const withBody = (code: string, body: string) => ctxTypes + code.replace("BODY", body);

pbQuerySourceTester.run("no-query-in-loop (destructured JsvmContext parameters)", asRule(noQueryInLoop), {
  valid: [
    {
      filename: pbQuerySourceFile,
      code: "interface JsvmContext { db: { fetch(id: string): void } } function f({ db }: JsvmContext, ids: string[]) { for (const id of ids) db.fetch(id); }",
    },
    {
      name: "a property that is no adapter, and a shadowing local",
      filename: pbQuerySourceFile,
      code: withBody("function f({ db, other }: JsvmContext & { other: { fetch(id: string): void } }, make: () => { fetch(id: string): void }, ids: string[]) { BODY }", "void db; for (const id of ids) { const db = make(); db.fetch(id); other.fetch(id); }"),
    },
  ],
  invalid: destructuredParams.map(([name, code]) => ({
    name,
    filename: pbQuerySourceFile,
    code: withBody(code, "for (const id of ids) { db.select().from(POSTS).fetchOne(); records.from(POSTS).fetchFirst(); }"),
    errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }, { messageId: "queryInLoop", data: { method: "fetchFirst" } }],
  })),
});

pbQuerySourceTester.run("no-unbounded-query (destructured JsvmContext parameters)", asRule(noUnboundedQuery), {
  valid: [{ filename: pbQuerySourceFile, code: `${ctxTypes}function f({ db }: JsvmContext) { return db.select().from(POSTS).limit(5).fetch(); }` }],
  invalid: destructuredParams.map(([name, code]) => ({
    name,
    filename: pbQuerySourceFile,
    code: withBody(code, "void records; void ids; return void db.select().from(POSTS).fetch();"),
    errors: [{ messageId: "pbQuerySelectWithoutLimit" }],
  })),
});

const noDbLayer = [{ layers: [{ name: "ui", files: ["**/pbq-source/**"] }], allow: [], dbAccess: ["data"] }];
pbQuerySourceTester.run("layer-boundaries dbAccess (destructured JsvmContext parameters)", asRule(layerBoundaries), {
  valid: [{ filename: pbQuerySourceFile, code: `${ctxTypes}function f({ db }: JsvmContext) { return db.select().from(POSTS); }`, options: noDbLayer }],
  invalid: destructuredParams.map(([name, code]) => ({
    name,
    filename: pbQuerySourceFile,
    code: withBody(code, "void ids; db.select().from(POSTS).fetchFirst(); records.delete(POSTS, \"x\");"),
    options: noDbLayer,
    errors: [{ messageId: "dbAccess" }, { messageId: "dbAccess" }],
  })),
});

const adapters = 'import { createContext, createDbx, createRecords } from "pb-query/jsvm"; import { createRecords as sdkRecords } from "pb-query/sdk"; ';
jsvmTester.run("no-global-app-in-transaction (pb-query contexts and adapters)", asRule(noGlobalAppInTransaction), {
  valid: [
    `${adapters}const ctx = createContext($app); ctx.records.create(POSTS, data); $app.runInTransaction((txApp) => { const tx = createContext(txApp); tx.records.create(POSTS, data); });`,
    `${adapters}const ctx = createContext($app); $app.runInTransaction((txApp) => { const ctx = createContext(txApp); ctx.db.update(POSTS).set(data).allRows().execute(); createDbx(txApp).deleteFrom(POSTS).allRows().execute(); });`,
    // A query built outside runs nothing by itself: it may be a subquery or a union member of the transaction's query.
    `${adapters}const ids = createDbx($app).select(POSTS.id).from(POSTS); $app.runInTransaction((txApp) => { createDbx(txApp).deleteFrom(POSTS).where(POSTS.id.in(ids.query)).execute(); });`,
    `${adapters}const remote = sdkRecords(pb); $app.runInTransaction((txApp) => { txApp.save(record); remote.from(POSTS); });`,
    "const ctx = makeContext($app); $app.runInTransaction((txApp) => { ctx.records.create(POSTS, data); txApp.save(record); });",
  ],
  invalid: [
    {
      code: `${adapters}const ctx = createContext($app); $app.runInTransaction((txApp) => { ctx.records.create(POSTS, data); txApp.save(record); });`,
      errors: [{ messageId: "outerAdapter" }],
    },
    {
      code: `${adapters}const ctx = createContext($app); const same = ctx; const { db } = ctx; const records = ctx.records; $app.runInTransaction((txApp) => { service(same, txApp); db.deleteFrom(POSTS).allRows().execute(); records.delete(POSTS, id); });`,
      errors: [{ messageId: "outerAdapter" }, { messageId: "outerAdapter" }, { messageId: "outerAdapter" }],
    },
    {
      code: `${adapters}routerAdd("POST", "/x", (e) => { const db = createDbx(e.app); const records = createRecords(e.app); e.app.runInTransaction((txApp) => { db.insertInto(POSTS).values(data).execute(); [1].forEach(() => records.create(POSTS, data)); txApp.save(a); }); });`,
      errors: [{ messageId: "outerAdapter" }, { messageId: "outerAdapter" }],
    },
  ],
});

pbQuerySourceTester.run("no-global-app-in-transaction (JsvmContext parameters)", asRule(noGlobalAppInTransaction), {
  valid: [],
  invalid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmApp, JsvmContext } from "pb-query/jsvm"; declare const POSTS: never; function f(app: JsvmApp, ctx: JsvmContext, { records }: JsvmContext) { app.runInTransaction(() => { ctx.records.delete(POSTS, "a"); records.delete(POSTS, "b"); }); }',
      errors: [{ messageId: "outerAdapter" }, { messageId: "outerAdapter" }],
    },
  ],
});

const builders =
  'import { createContext, createDbx, createRecordSql } from "pb-query/jsvm"; import { select } from "pb-query/sql"; ' +
  "const ctx = createContext($app); const remove = ctx.db.deleteFrom(POSTS).where(POSTS.id.eq(id)); const rows = ctx.db.select(POSTS.id).from(POSTS); " +
  "const records = ctx.records.from(POSTS); const native = createRecordSql($app, $dbx).from(POSTS); ";
const inTransaction = (body: string) => `${builders}$app.runInTransaction((txApp) => { const tx = createContext(txApp); ${body} });`;

jsvmTester.run("no-global-app-in-transaction (pb-query queries built outside)", asRule(noGlobalAppInTransaction), {
  valid: [
    { name: ".query as a subquery", code: inTransaction("tx.db.deleteFrom(POSTS).where(POSTS.id.in(rows.query)).execute();") },
    { name: "a union member", code: inTransaction("tx.db.select(POSTS.id).from(POSTS).union(rows).limit(5).fetch();") },
    { name: ".compile()", code: inTransaction("log(remove.compile().sql, rows.query.compile());") },
    { name: "building on it without running it", code: inTransaction("const more = rows.where(POSTS.score.gt(1)); tx.db.deleteFrom(POSTS).where(POSTS.id.in(more.query)).execute();") },
    { name: "queries of the transaction app", code: inTransaction("const own = tx.db.deleteFrom(POSTS).allRows(); own.execute(); const list = tx.records.from(POSTS); list.fetchAll();") },
    { name: "a shadowing query of the transaction app", code: inTransaction("const remove = tx.db.deleteFrom(POSTS).allRows(); remove.execute();") },
    { name: "running it outside the callback", code: `${inTransaction("tx.db.deleteFrom(POSTS).allRows().execute();")} remove.execute(); rows.fetch();` },
    { name: "a query of the DSL, which has no app", code: inTransaction("const dsl = select(POSTS.id).from(POSTS); dsl.compile();") },
    { name: "an unrelated object with the same methods", code: `const job = makeJob(); $app.runInTransaction((txApp) => { job.execute(); job.fetch(); txApp.save(record); });` },
  ],
  invalid: [
    { name: "execute()", code: inTransaction("remove.execute();"), errors: [{ messageId: "outerQuery", data: { method: "execute" } }] },
    ...["fetch", "fetchFirst", "fetchOne"].map((method) => ({
      name: `${method}() of every adapter`,
      code: inTransaction(`rows.${method}(); records.${method}(); native.${method}();`),
      errors: Array.from({ length: 3 }, () => ({ messageId: "outerQuery", data: { method } })),
    })),
    {
      name: "fetchAll() and fetchPage() of the Record adapter",
      code: inTransaction("records.fetchAll(); records.fetchPage(1, 20);"),
      errors: [{ messageId: "outerQuery", data: { method: "fetchAll" } }, { messageId: "outerQuery", data: { method: "fetchPage" } }],
    },
    {
      name: "continued inside the callback, through an alias and in a nested function",
      code: inTransaction("rows.limit(5).fetch(); const more = rows.where(POSTS.score.gt(1)); const same = more; [1].forEach(() => same.fetchFirst());"),
      errors: [{ messageId: "outerQuery", data: { method: "fetch" } }, { messageId: "outerQuery", data: { method: "fetchFirst" } }],
    },
    {
      name: "a handler's e.app",
      code: 'import { createDbx } from "pb-query/jsvm"; routerAdd("POST", "/x", (e) => { const query = createDbx(e.app).update(POSTS).set(data).allRows(); e.app.runInTransaction((txApp) => { txApp.save(a); query.execute(); }); });',
      errors: [{ messageId: "outerQuery", data: { method: "execute" } }],
    },
    {
      name: "once when the adapter itself is the outer one",
      code: inTransaction("ctx.db.select(POSTS.id).from(POSTS).fetch(); const late = ctx.db.deleteFrom(POSTS).allRows(); late.execute();"),
      errors: [{ messageId: "outerAdapter" }, { messageId: "outerAdapter" }],
    },
  ],
});

pbQuerySourceTester.run("no-global-app-in-transaction (queries of JsvmContext parameters)", asRule(noGlobalAppInTransaction), {
  valid: [],
  invalid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmApp, JsvmContext } from "pb-query/jsvm"; declare const POSTS: never; function f(app: JsvmApp, { db }: JsvmContext) { const query = db.deleteFrom(POSTS).allRows(); app.runInTransaction(() => { query.execute(); }); }',
      errors: [{ messageId: "outerQuery", data: { method: "execute" } }],
    },
  ],
});
