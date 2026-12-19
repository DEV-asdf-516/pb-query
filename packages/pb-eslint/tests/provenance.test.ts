import { join } from "node:path";
import layerBoundaries from "../src/rules/layer-boundaries.js";
import noGlobalAppInTransaction from "../src/rules/no-global-app-in-transaction.js";
import noQueryInLoop from "../src/rules/no-query-in-loop.js";
import noUnboundedQuery from "../src/rules/no-unbounded-query.js";
import { asRule, jsvmTester, provenanceFile, provenanceTester, scriptTester } from "./rule-tester.js";

// Goal 5.1 and the 5.2 hook: pb-query factories are recognized through ESM, CommonJS require and verified local bundles.

/** The 5.2 hook; `load` binds make and repository inside the handler, `prelude` (line 1) at the top of the file. */
const hook = (load: string, prelude = "") => `${prelude}
routerAdd("POST", "/example", (e) => {
  ${load}
  const data = { title: "example" };
  const outer = make(e.app);
  e.app.runInTransaction((txApp) => {
    repository.save(outer, data);
    repository.save(make(txApp), data);
  });
  return e.json(200, { ok: true });
});`;
/** repository.save(outer, data) is reported once, on `outer`; repository.save(make(txApp), data) is not. */
const outerSave = [{ messageId: "outerAdapter", line: 7, column: 21 }];

const bundleLoad = "const { createContext: make, repository } = require(`${__hooks}/lib/posts.js`);";
const postsModule = (exports: Record<string, unknown>) => ({ "pb-eslint": { modules: [{ require: "/lib/posts.js", exports }] } });
const mapped = postsModule({ createContext: { source: "pb-query/jsvm", name: "createContext" } });
const remote = {
  "pb-eslint": { modules: [{ require: "/lib/remote.js", exports: { remoteRecords: { source: "pb-query/sdk", name: "createRecords" } } }] },
};

/** An outer adapter of each kind used inside a transaction: `create` makes it from e.app. */
const sdkInTransaction = (load: string, create: string) => `routerAdd("POST", "/x", (e) => {
  ${load}
  const outer = ${create};
  e.app.runInTransaction((txApp) => { outer.from(POSTS).getOne(id); });
});`;

scriptTester.run("no-global-app-in-transaction (CommonJS hook)", asRule(noGlobalAppInTransaction), {
  valid: [
    // A dynamic path without a mapping, a mapping that does not match its static tail, and a path with no static tail.
    hook(bundleLoad),
    { code: hook(bundleLoad), settings: { "pb-eslint": { modules: [{ require: "/lib/other.js", exports: { createContext: { source: "pb-query/jsvm", name: "createContext" } } }] } } },
    { code: hook("const { createContext: make, repository } = require(`${__hooks}${name}`);"), settings: mapped },
    // A bare-string value, a value naming no pb-query export, and an export the entry does not list.
    { code: hook(bundleLoad), settings: postsModule({ createContext: "createContext" }) },
    { code: hook(bundleLoad), settings: postsModule({ createContext: { source: "pb-query/jsvm", name: "makeThing" } }) },
    { code: hook(bundleLoad), settings: postsModule({ make: { source: "pb-query/jsvm", name: "createContext" } }) },
    // A shadowed require, a same-named module, a same-named function and let-reassigned aliases.
    hook('const { createContext: make } = require("pb-query/jsvm");', "function require(path) { return modules[path]; }"),
    hook('const { createContext: make } = require("./pb-query/jsvm");'),
    hook("", "function make(app) { return { db: app }; }"),
    hook('let make = require("pb-query/jsvm").createContext; make = other;'),
    hook('let q = require("pb-query/jsvm"); q = other; const make = q.createContext;'),
    // SDK createRecords, required directly or mapped to pb-query/sdk, gets no transaction diagnostic.
    sdkInTransaction('const { createRecords } = require("pb-query/sdk");', "createRecords(pb)"),
    { code: sdkInTransaction("const { remoteRecords } = require(`${__hooks}/lib/remote.js`);", "remoteRecords(pb)"), settings: remote },
    // A query built from txApp inside the callback through a module object or a require call.
    'const q = require("pb-query/jsvm"); routerAdd("POST", "/x", (e) => { e.app.runInTransaction((txApp) => { q.createDbx(txApp).select(POSTS.id).from(POSTS).fetch(); require("pb-query/jsvm").createContext(txApp).db.select(POSTS.id).from(POSTS).fetch(); }); });',
  ],
  invalid: [
    // The 5.2 hook with a settings mapping: the same single report as the ESM form below.
    { code: hook(bundleLoad), settings: mapped, errors: outerSave },
    { code: hook(bundleLoad), settings: postsModule({ createContext: { source: "pb-query/jsvm", name: "createContext" }, repository: "repository" }), errors: outerSave },
    // Goal 5.1 rows in a CommonJS script.
    { code: hook('const { createContext: make } = require("pb-query/jsvm");'), errors: outerSave },
    { code: hook('const q = require("pb-query/jsvm"); const alias = q; const make = alias.createContext;'), errors: outerSave },
    { code: hook('const make = require("pb-query/jsvm").createContext;'), errors: outerSave },
    {
      code: 'routerAdd("POST", "/x", (e) => { const ctx = require("pb-query/jsvm").createContext(e.app); const { db } = ctx; const records = ctx.records; e.app.runInTransaction((txApp) => { db.select(POSTS.id).from(POSTS).fetch(); records.from(POSTS).getOne(id); }); });',
      errors: [{ messageId: "outerAdapter" }, { messageId: "outerAdapter" }],
    },
    {
      code: 'const q = require("pb-query/jsvm"); routerAdd("POST", "/x", (e) => { const outside = q.createDbx(e.app).select(POSTS.id).from(POSTS); e.app.runInTransaction((txApp) => { outside.fetch(); }); });',
      errors: [{ messageId: "outerQuery", data: { method: "fetch" } }],
    },
    {
      // createSchemaSql is a pb-query/jsvm adapter like the others.
      code: 'const { createSchemaSql } = require("pb-query/jsvm"); routerAdd("POST", "/x", (e) => { const schema = createSchemaSql(e.app); e.app.runInTransaction((txApp) => { schema.execute(statement); }); });',
      errors: [{ messageId: "outerAdapter" }],
    },
  ],
});

jsvmTester.run("no-global-app-in-transaction (ESM hook)", asRule(noGlobalAppInTransaction), {
  valid: [
    `import { createRecords } from "pb-query/sdk";\n${sdkInTransaction("", "createRecords(pb)")}`,
    `import * as sdk from "pb-query/sdk";\n${sdkInTransaction("", "sdk.createRecords(pb)")}`,
  ],
  invalid: [
    { code: hook("", 'import { createContext as make } from "pb-query/jsvm"; import { repository } from "./lib/posts.js";'), errors: outerSave },
    { code: hook("const make = pbq.createContext;", 'import * as pbq from "pb-query/jsvm"; import { repository } from "./lib/posts.js";'), errors: outerSave },
  ],
});

provenanceTester.run("no-global-app-in-transaction (typed local bundles)", asRule(noGlobalAppInTransaction), {
  valid: [
    // A same-named function of a local bundle, and SDK createRecords re-exported by one.
    { filename: provenanceFile, code: hook("const { createContext: make, repository } = require(`${__hooks}/lib/other.js`);") },
    { filename: provenanceFile, code: sdkInTransaction("const { remoteRecords } = require(`${__hooks}/lib/remote.js`);", "remoteRecords(pb)") },
    // A let alias loses provenance even when its type is known.
    { filename: provenanceFile, code: hook("let { createContext: make, repository } = require(`${__hooks}/lib/posts.js`);") },
  ],
  invalid: [
    // The 5.2 hook verified by type information alone, and with the settings mapping as well.
    { filename: provenanceFile, code: hook(bundleLoad), errors: outerSave },
    { filename: provenanceFile, code: hook(bundleLoad), settings: mapped, errors: outerSave },
    { filename: provenanceFile, code: hook("", 'import { createContext as make } from "pb-query/jsvm"; import { repository } from "./lib/posts.js";'), errors: outerSave },
  ],
});

scriptTester.run("no-query-in-loop (CommonJS provenance)", asRule(noQueryInLoop), {
  valid: [
    'const { createContext: make } = require("./pb-query/jsvm"); const { db } = make($app); for (const id of ids) { db.select(POSTS.id).from(POSTS).fetch(); }',
    'let q = require("pb-query/jsvm"); q = other; const db = q.createDbx($app); for (const id of ids) { db.select(POSTS.id).from(POSTS).fetch(); }',
  ],
  invalid: [
    {
      // make(e.app), its db and records through destructuring and aliases.
      code: 'const { createContext: make } = require("pb-query/jsvm"); routerAdd("GET", "/x", (e) => { const ctx = make(e.app); const { db: sql } = ctx; const records = ctx.records; for (const id of ids) { sql.select(POSTS.id).from(POSTS).fetchOne(); records.from(POSTS).getOne(id); } });',
      errors: [
        { messageId: "queryInLoop", data: { method: "fetchOne" } },
        { messageId: "queryInLoop", data: { method: "getOne" } },
      ],
    },
    {
      code: 'const q = require("pb-query/jsvm"); const alias = q; const db = alias.createDbx($app); for (const id of ids) { db.select(POSTS.id).from(POSTS).fetchFirst(); require("pb-query/jsvm").createContext($app).db.values([1]).fetch(); }',
      errors: [
        { messageId: "queryInLoop", data: { method: "fetchFirst" } },
        { messageId: "queryInLoop", data: { method: "fetch" } },
      ],
    },
    {
      code: "const { createContext: make } = require(`${__hooks}/lib/posts.js`); for (const id of ids) { make($app).db.select(POSTS.id).from(POSTS).fetchOne(); }",
      settings: mapped,
      errors: [{ messageId: "queryInLoop", data: { method: "fetchOne" } }],
    },
    {
      // RETURNING fetches, withCtes fetches and createSchemaSql terminals.
      code: 'const { createDbx, createSchemaSql } = require("pb-query/jsvm"); const db = createDbx($app); const schema = createSchemaSql($app); for (const id of ids) { db.insertInto(POSTS).values({ id }).returning(POSTS.id).fetchOne(); db.withCtes(recent).select(recent.id).from(recent).fetch(); schema.fetch(pragmaRead("table_info", id)); schema.execute(statement); }',
      options: [{ includeWrites: true }],
      errors: [
        { messageId: "queryInLoop", data: { method: "fetchOne" } },
        { messageId: "queryInLoop", data: { method: "fetch" } },
        { messageId: "queryInLoop", data: { method: "fetch" } },
        { messageId: "writeInLoop", data: { method: "execute" } },
      ],
    },
  ],
});

scriptTester.run("no-unbounded-query (CommonJS provenance)", asRule(noUnboundedQuery), {
  valid: [
    'const q = require("pb-query/jsvm"); q.createDbx($app).select(POSTS.id).from(POSTS).limit(10).fetch();',
    // RETURNING rows, INSERT ... SELECT included, are bounded by the write.
    'const q = require("pb-query/jsvm"); q.createDbx($app).insertInto(POSTS).select(source).returning(POSTS.id).fetch();',
    'const q = require("./pb-query/jsvm"); q.createDbx($app).select(POSTS.id).from(POSTS).fetch();',
  ],
  invalid: [
    {
      code: 'const q = require("pb-query/jsvm"); q.createDbx($app).select(POSTS.id).from(POSTS).fetch();',
      errors: [{ messageId: "pbQuerySelectWithoutLimit" }],
    },
    {
      code: "const { createContext: make } = require(`${__hooks}/lib/posts.js`); make($app).db.select(POSTS.id).from(POSTS).fetch();",
      settings: mapped,
      errors: [{ messageId: "pbQuerySelectWithoutLimit" }],
    },
  ],
});

const file = (path: string) => join(process.cwd(), path);
const layerOptions = [{ layers: [{ name: "service", files: ["app/service/**"] }, { name: "data", files: ["app/data/**"] }], allow: [], dbAccess: ["data"] }];

scriptTester.run("layer-boundaries (CommonJS provenance)", asRule(layerBoundaries), {
  valid: [
    { filename: file("app/data/posts.js"), code: 'const q = require("pb-query/jsvm"); q.createDbx($app).select(POSTS.id).from(POSTS).fetch();', options: layerOptions },
    // Building is not access, and unknown provenance is not reported.
    { filename: file("app/service/posts.js"), code: 'const q = require("pb-query/jsvm"); q.createDbx($app).select(POSTS.id).from(POSTS);', options: layerOptions },
    { filename: file("app/service/posts.js"), code: "const { createContext: make } = require(`${__hooks}/lib/posts.js`); make($app).db.select(POSTS.id).from(POSTS).fetch();", options: layerOptions },
  ],
  invalid: [
    {
      filename: file("app/service/posts.js"),
      code: 'const q = require("pb-query/jsvm"); q.createDbx($app).select(POSTS.id).from(POSTS).fetch(); q.createSchemaSql($app).execute(statement);',
      options: layerOptions,
      errors: [
        { messageId: "dbAccess", data: { layer: "service", method: "fetch", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "service", method: "execute", allowed: "data" } },
      ],
    },
    {
      filename: file("app/service/posts.js"),
      code: "const { createContext: make } = require(`${__hooks}/lib/posts.js`); make($app).db.select(POSTS.id).from(POSTS).fetch();",
      settings: mapped,
      options: layerOptions,
      errors: [{ messageId: "dbAccess", data: { layer: "service", method: "fetch", allowed: "data" } }],
    },
  ],
});
