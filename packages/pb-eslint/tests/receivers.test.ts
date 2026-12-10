import { join } from "node:path";
import layerBoundaries from "../src/rules/layer-boundaries.js";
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
    'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app, dbx); for (const id of ids) { db.select(POSTS.id).from(POSTS); }',
    {
      code: 'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app, dbx); for (const id of ids) { db.update(POSTS).set({ n: 1 }).where(POSTS.id.eq(id)); }',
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
      code: 'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app, dbx); for (const id of ids) { db.select(POSTS.id).from(POSTS).where(POSTS.id.eq(id)).fetchOne(); }',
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
        'import { createRecords as records, createDbx } from "pb-query/jsvm"; const db = createDbx(app, dbx); ' +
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
    'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app, dbx); db.select(POSTS.id).from(POSTS).limit(20).fetch();',
    'import { createDbx } from "pb-query/jsvm"; const db = createDbx(app, dbx); const q = db.select(POSTS.id).from(POSTS); q.fetchFirst(); q.limit(5).fetch();',
    'import { createDbx } from "./db.js"; createDbx(app, dbx).select(POSTS.id).from(POSTS).fetch();',
    { code: 'function f(query) { query.select("id").from("posts").limit(10).all(rows); }', settings: names },
  ],
  invalid: [
    {
      code: 'import { createDbx } from "pb-query/jsvm"; createDbx(app, dbx).select(POSTS.id).from(POSTS).where(POSTS.score.gt(1)).fetch();',
      errors: [{ messageId: "pbQuerySelectWithoutLimit" }],
    },
    {
      // pb-query builders are immutable: a limit() on another reference does not bound this one.
      code: 'import { createDbx } from "pb-query/jsvm"; const q = createDbx(app, dbx).select(POSTS.id).from(POSTS); q.limit(5); q.fetch();',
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
    { filename: file("app/data/posts.js"), code: 'import { createDbx } from "pb-query/jsvm"; createDbx(app, dbx).select(POSTS.id).from(POSTS).fetch();', options: layerOptions },
    // Building a query touches nothing.
    {
      filename: file("app/ui/page.js"),
      code: 'import { createRecords } from "pb-query/sdk"; import { createDbx } from "pb-query/jsvm"; createRecords(pb).from(POSTS).where(POSTS.id.eq(id)); createDbx(app, dbx).select(POSTS.id).from(POSTS);',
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
        'import { createDbx, createRecords } from "pb-query/jsvm"; const db = createDbx(app, dbx); db.select(POSTS.id).from(POSTS).fetchOne(); ' +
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
