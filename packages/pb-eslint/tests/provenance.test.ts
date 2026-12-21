import { join } from "node:path";
import { Linter } from "eslint";
import { expect, it } from "vitest";
import { JSVM_GLOBALS } from "../src/configs/jsvm-globals.js";
import layerBoundaries from "../src/rules/layer-boundaries.js";
import noGlobalAppInTransaction from "../src/rules/no-global-app-in-transaction.js";
import noHookOuterScope from "../src/rules/no-hook-outer-scope.js";
import noNodeInJsvm from "../src/rules/no-node-in-jsvm.js";
import noQueryInLoop from "../src/rules/no-query-in-loop.js";
import noUnboundedQuery from "../src/rules/no-unbounded-query.js";
import noUnsafeQueryInterpolation from "../src/rules/no-unsafe-query-interpolation.js";
import preferQueryBuilder from "../src/rules/prefer-query-builder.js";
import preferTypedFields from "../src/rules/prefer-typed-fields.js";
import { asRule, jsvmTester, pbQuerySourceFile, pbQuerySourceTester, provenanceFile, provenanceTester, scriptTester } from "./rule-tester.js";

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

pbQuerySourceTester.run("no-query-in-loop (app types of the pb-query entries)", asRule(noQueryInLoop), {
  valid: [
    {
      filename: pbQuerySourceFile,
      code: "interface JsvmUnsafeRecordsApp { saveNoValidate(record: unknown): void } function f(app: JsvmUnsafeRecordsApp, records: unknown[]) { for (const record of records) app.saveNoValidate(record); }",
      options: [{ includeWrites: true }],
    },
  ],
  invalid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmUnsafeRecordsApp } from "pb-query/jsvm"; function f(app: JsvmUnsafeRecordsApp, records: never[]) { for (const record of records) app.saveNoValidate(record); }',
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "saveNoValidate" } }],
    },
    ...["JsvmAuthRecordsApp", "JsvmCollectionsApp"].map((type) => ({
      filename: pbQuerySourceFile,
      code: `import type { ${type} } from "pb-query/jsvm"; function f(app: ${type}, names: string[]) { for (const name of names) app.findCachedCollectionByNameOrId(name); }`,
      errors: [{ messageId: "queryInLoop", data: { method: "findCachedCollectionByNameOrId" } }],
    })),
  ],
});

/** One entry: how it is created, a call that runs something, one that does not, and its call that reads without a bound. */
interface Entry {
  factory: string;
  runs: string;
  builds: string;
  unbounded?: string;
}
const JSVM_ENTRIES: Entry[] = [
  { factory: "createRecords", runs: "findById(POSTS, id)", builds: "build(POSTS, data)", unbounded: "findAll(POSTS)" },
  { factory: "createAuthRecords", runs: "findOTPById(id)", builds: "toString()", unbounded: "findAllOTPsByCollection(USERS)" },
  { factory: "createCollections", runs: "rules(POSTS)", builds: "toString()" },
  { factory: "createUnsafeRecords", runs: "truncate(POSTS)", builds: "getRaw(POSTS, post, POSTS.title)" },
];
const SDK_ENTRIES: Entry[] = [
  { factory: "createRecords", runs: "deleteWithResult(POSTS, id)", builds: "from(POSTS)", unbounded: "from(POSTS).fetchAll()" },
  { factory: "createAuth", runs: "authRefresh(USERS)", builds: "toString()" },
  { factory: "createBatch", runs: "delete(POSTS, id).send()", builds: "delete(POSTS, id)" },
  { factory: "createFiles", runs: "token()", builds: "url(POSTS, id, POSTS.cover, name)" },
  { factory: "createRealtime", runs: "subscribe(POSTS, id, callback)", builds: "toString()" },
  { factory: "createCollections", runs: "rules(POSTS)", builds: "toString()", unbounded: "fetchAll()" },
];
const ENTRIES = [
  ...JSVM_ENTRIES.map((entry) => ({ ...entry, module: "pb-query/jsvm", source: "$app" })),
  ...SDK_ENTRIES.map((entry) => ({ ...entry, module: "pb-query/sdk", source: "pb" })),
];
type LoadedEntry = (typeof ENTRIES)[number];

/** Every form of loading a factory: the code that loads it and the callee that names it afterwards. */
const FORMS: { sourceType: "module" | "script"; load: (entry: LoadedEntry) => [prelude: string, callee: string] }[] = [
  { sourceType: "module", load: ({ factory, module }) => [`import { ${factory} } from "${module}";`, factory] },
  { sourceType: "module", load: ({ factory, module }) => [`import { ${factory} as make } from "${module}";`, "make"] },
  { sourceType: "module", load: ({ factory, module }) => [`import * as q from "${module}";`, `q.${factory}`] },
  { sourceType: "script", load: ({ factory, module }) => [`const { ${factory}: make } = require("${module}");`, "make"] },
  { sourceType: "script", load: ({ factory, module }) => [`const q = require("${module}"); const alias = q; const make = alias.${factory};`, "make"] },
];

/** The message IDs of one rule for the code that write makes of every entry, in every form of loading it. */
function reportsOf(entries: readonly LoadedEntry[], rule: unknown, write: (adapter: string, entry: LoadedEntry) => string, options: unknown[] = [], filename = "hook.js") {
  return entries.flatMap((entry) =>
    FORMS.map(({ sourceType, load }) => {
      const [prelude, callee] = load(entry);
      const messages = new Linter().verify(
        `${prelude}\n${write(`${callee}(${entry.source})`, entry)}`,
        [
          {
            files: ["**/*.js"],
            languageOptions: { sourceType, globals: Object.fromEntries(JSVM_GLOBALS.map((name) => [name, "readonly" as const])) },
            plugins: { pb: { rules: { checked: asRule(rule) } } },
            rules: { "pb/checked": ["error", ...options] },
          },
        ],
        { filename },
      );
      return { name: `${entry.module} ${entry.factory} ${prelude}`, reports: messages.map(({ messageId, message, line }) => `${messageId ?? message}:${line}`) };
    }),
  );
}
/** Each entry gets the expected reports in every form. */
function expectReports(seen: ReturnType<typeof reportsOf>, expected: string[]) {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).toEqual(seen.map(({ name }) => ({ name, reports: expected })));
}
const jsvmEntries = ENTRIES.filter(({ module }) => module === "pb-query/jsvm");
const sdkEntries = ENTRIES.filter(({ module }) => module === "pb-query/sdk");
const bounded = ENTRIES.filter(({ unbounded }) => unbounded === undefined);
const withFullRead = (entries: readonly LoadedEntry[]) => entries.filter(({ unbounded }) => unbounded !== undefined);

it("reports every run of a pb-query entry in a loop and no building [api:jsvm.lint.no-query-in-loop] [api:sdk.lint.no-query-in-loop]", () => {
  const writes = [{ includeWrites: true }];
  for (const entry of ENTRIES) {
    const isWrite = ["createUnsafeRecords", "createAuth"].includes(entry.factory) || entry.runs.startsWith("deleteWithResult");
    const expected = entry.factory === "createBatch" ? "sendInLoop:2" : isWrite ? "writeInLoop:2" : "queryInLoop:2";
    expectReports(reportsOf([entry], noQueryInLoop, (adapter, { runs }) => `for (const id of ids) { ${adapter}.${runs}; }`, writes), [expected]);
  }
  expectReports(reportsOf(ENTRIES, noQueryInLoop, (adapter, { builds }) => `for (const id of ids) { ${adapter}.${builds}; }`, writes), []);
  expectReports(reportsOf(ENTRIES, noQueryInLoop, (adapter, { runs }) => `${adapter}.${runs};`, writes), []);
});

it("reports send() of a batch in a loop and not the queueing of its items [api:sdk.lint.batch-send-in-loop]", () => {
  const batch = sdkEntries.filter(({ factory }) => factory === "createBatch");
  expectReports(reportsOf(batch, noQueryInLoop, (adapter) => `for (const part of parts) { let batch = ${adapter}; for (const id of part) batch = batch.delete(POSTS, id);\nbatch.send(); }`), ["sendInLoop:3"]);
  expectReports(reportsOf(batch, noQueryInLoop, (adapter) => `let batch = ${adapter}; for (const id of ids) batch = batch.create(POSTS, { id }).upsert(POSTS, { id });\nbatch.send();`), []);
});

it("reports the full reads of every pb-query entry and no bounded one [api:jsvm.lint.no-unbounded-query] [api:sdk.lint.no-unbounded-query]", () => {
  expectReports(reportsOf(withFullRead(jsvmEntries), noUnboundedQuery, (adapter, { unbounded }) => `${adapter}.${unbounded};`), ["recordsWithoutLimit:2"]);
  expectReports(reportsOf(withFullRead(sdkEntries), noUnboundedQuery, (adapter, { unbounded }) => `${adapter}.${unbounded};`), ["recordsWithoutLimit:2"]);
  expect(bounded.map(({ factory }) => factory)).toEqual(["createCollections", "createUnsafeRecords", "createAuth", "createBatch", "createFiles", "createRealtime"]);
  expectReports(reportsOf(ENTRIES, noUnboundedQuery, (adapter, { runs, builds }) => `${adapter}.${runs}; ${adapter}.${builds};`), []);
});

it("reports every run of a pb-query entry outside the dbAccess layers [api:jsvm.lint.layer-boundaries] [api:sdk.lint.layer-boundaries]", () => {
  const lint = (path: string, write: (adapter: string, entry: LoadedEntry) => string) => reportsOf(ENTRIES, layerBoundaries, write, layerOptions, path);
  expectReports(lint("app/service/posts.js", (adapter, { runs }) => `${adapter}.${runs};`), ["dbAccess:2"]);
  expectReports(lint("app/service/posts.js", (adapter, { builds }) => `${adapter}.${builds};`), []);
  expectReports(lint("app/data/posts.js", (adapter, { runs }) => `${adapter}.${runs};`), []);
});

it("reports every pb-query/jsvm entry of an outer app in a transaction and no pb-query/sdk entry [api:jsvm.lint.no-global-app-in-transaction]", () => {
  const outer = (adapter: string, { runs }: LoadedEntry) => `const outer = ${adapter};\n$app.runInTransaction((txApp) => { outer.${runs}; });`;
  expectReports(reportsOf(jsvmEntries, noGlobalAppInTransaction, outer), ["outerAdapter:3"]);
  expectReports(reportsOf(sdkEntries, noGlobalAppInTransaction, outer), []);
  expectReports(reportsOf(jsvmEntries, noGlobalAppInTransaction, (adapter, { runs }) => `$app.runInTransaction((txApp) => { ${adapter.replace("$app", "txApp")}.${runs}; });`), []);
});

it("reports spliced filter text of the pb-query entries that take one [api:jsvm.lint.no-unsafe-query-interpolation] [api:sdk.lint.no-unsafe-query-interpolation]", () => {
  const text = (entries: readonly LoadedEntry[], factory: string, call: string) => reportsOf(entries.filter((entry) => entry.factory === factory), noUnsafeQueryInterpolation, (adapter) => `${adapter}.${call};`);
  expectReports(text(jsvmEntries, "createRecords", "canAccess(post, info, `owner = ${id}`)"), ["unsafeInterpolation:2"]);
  expectReports(text(jsvmEntries, "createRecords", 'canAccess(post, info, "owner = @request.auth.id")'), []);
  expectReports(text(sdkEntries, "createCollections", "getFirstListItem(`name = ${name}`)"), ["unsafeInterpolation:2"]);
  expectReports(text(sdkEntries, "createCollections", "getFirstListItem('name = \"posts\"')"), []);
  expectReports(reportsOf(ENTRIES, noUnsafeQueryInterpolation, (adapter, { runs, builds }) => `${adapter}.${runs.replace("id", "`a${id}`")}; ${adapter}.${builds};`), []);
});

it("keeps an adapter of every pb-query/jsvm entry inside the hook handler [api:jsvm.lint.no-hook-outer-scope]", () => {
  const route = (body: string) => `routerAdd("GET", "/x", (e) => { ${body} });`;
  expectReports(reportsOf(jsvmEntries, noHookOuterScope, (adapter, { runs }) => `const adapter = ${adapter};\n${route(`adapter.${runs};`)}`), ["outerReference:3"]);
  const required = jsvmEntries.map(({ factory, runs }) => route(`const { ${factory}: make } = require("pb-query/jsvm"); make(e.app).${runs};`));
  for (const code of required) expect(new Linter().verify(code, { plugins: { pb: { rules: { checked: asRule(noHookOuterScope) } } }, languageOptions: { sourceType: "script" }, rules: { "pb/checked": "error" } })).toEqual([]);
});

it("takes pb-query/jsvm for no Node module and reports one beside every entry [api:jsvm.lint.no-node-in-jsvm]", () => {
  expectReports(reportsOf(jsvmEntries, noNodeInJsvm, (adapter, { runs }) => `${adapter}.${runs};`), []);
  const beside = reportsOf(jsvmEntries, noNodeInJsvm, (adapter, { runs }) => `${adapter}.${runs};\nrequire("node:fs");`);
  expect(beside.map(({ reports }) => reports.length)).toEqual(beside.map(() => 1));
});

it("takes every pb-query entry for a builder and reports raw SQL beside it [api:jsvm.lint.prefer-query-builder] [api:sdk.lint.prefer-query-builder]", () => {
  expectReports(reportsOf(ENTRIES, preferQueryBuilder, (adapter, { runs, builds }) => `${adapter}.${runs}; ${adapter}.${builds};`), []);
  expectReports(reportsOf(ENTRIES, preferQueryBuilder, (adapter, { runs }) => `${adapter}.${runs};\n$app.db().newQuery("SELECT 1").execute();`), ["preferBuilder:3"]);
});

it("accepts collection objects in every pb-query/jsvm entry and reports a native name beside it [api:jsvm.lint.prefer-typed-fields]", () => {
  expectReports(reportsOf(jsvmEntries, preferTypedFields, (adapter, { runs, builds }) => `${adapter}.${runs}; ${adapter}.${builds};`), []);
  expectReports(reportsOf(jsvmEntries, preferTypedFields, (adapter, { runs }) => `${adapter}.${runs};\n$app.findRecordById("posts", id);`), ["literalName:3"]);
});
