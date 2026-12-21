import { join } from "node:path";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import rule from "../src/rules/layer-boundaries.js";
import noGlobalAppInTransaction from "../src/rules/no-global-app-in-transaction.js";
import { JSVM_GLOBALS } from "../src/configs/jsvm-globals.js";
import { asRule, pbQuerySourceFile, pbQuerySourceTester, plainTester, scriptTester } from "./rule-tester.js";

const file = (path: string) => join(process.cwd(), path);
const layers = [
  { name: "ui", files: ["app/ui/**"] },
  { name: "service", files: ["app/service/**/*.js"] },
  { name: "data", files: ["app/data/**"] },
];
const options = [{ layers, allow: [{ from: "ui", to: ["service"] }, { from: "service", to: ["data"] }], dbAccess: ["data"] }];

plainTester.run("layer-boundaries", asRule(rule), {
  valid: [
    { filename: file("app/ui/page.js"), code: 'import { list } from "../service/posts.js";', options },
    { filename: file("app/service/posts.js"), code: 'import { rows } from "../data/posts"; import { fmt } from "./fmt.js";', options },
    { filename: file("app/data/posts.js"), code: '$app.findRecordById(POSTS, id); $app.db().select("id").from(POSTS).all(r);', options },
    // Files outside every layer and bare package specifiers are not checked.
    { filename: file("scripts/seed.js"), code: 'import x from "../app/data/posts.js"; $app.save(r);', options },
    { filename: file("app/ui/page.js"), code: 'import PocketBase from "pocketbase"; const pb = new PocketBase(); pb.collection(POSTS).getList(1, 1);', options },
    // Without dbAccess, DB calls are not restricted; unrelated receivers never count.
    { filename: file("app/ui/page.js"), code: "$app.findRecordById(POSTS, id);", options: [{ layers, allow: [] }] },
    { filename: file("app/ui/page.js"), code: "repo.findRecordById(POSTS, id); other.db().select('id');", options },
  ],
  invalid: [
    {
      filename: file("app/ui/page.js"),
      code: 'import { rows } from "../data/posts.js";',
      options,
      errors: [{ messageId: "forbiddenImport", data: { from: "ui", to: "data" } }],
    },
    {
      filename: file("app/data/posts.js"),
      code: 'const svc = require("../service/posts.js"); export * from "../ui/page.js";',
      options,
      errors: [{ messageId: "forbiddenImport", data: { from: "data", to: "service" } }, { messageId: "forbiddenImport", data: { from: "data", to: "ui" } }],
    },
    {
      filename: file("app/service/posts.js"),
      code: 'routerAdd("GET", "/x", (e) => e.app.findRecordsByFilter(POSTS, "")); $app.db().select("id").from(POSTS).all(r);',
      options,
      errors: [
        { messageId: "dbAccess", data: { layer: "service", method: "findRecordsByFilter", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "service", method: "db", allowed: "data" } },
      ],
    },
  ],
});

// transactionControl: services may start transactions, while running queries stays database access checked by dbAccess.
const serviceLayers = [
  { name: "service", files: ["app/service/**"] },
  { name: "repository", files: ["app/repository/**"] },
  { name: "typed", files: ["tests/fixtures/pbq-source/**"] },
];
const txOptions = [{ layers: serviceLayers, allow: [{ from: "service", to: ["repository"] }], dbAccess: ["repository"], transactionControl: ["service"] }];
const withoutTx = [{ layers: serviceLayers, allow: [{ from: "service", to: ["repository"] }], dbAccess: ["repository"] }];
const service = file("app/service/posts.js");
const repository = file("app/repository/posts.js");
const esm = 'import { createContext } from "pb-query/jsvm"; import * as repo from "../repository/posts.js";\n';
const cjs = 'const { createContext: make } = require("pb-query/jsvm"); const repo = require("../repository/posts.js"); const createContext = make;\n';
const dbAccess = (method: string, layer = "service") => ({ messageId: "dbAccess", data: { layer, method, allowed: "repository" } });
const wrapper = { "pb-eslint": { transactionWrappers: [{ name: "withTx", callbackArg: 1 }] } };

/** A service that starts a transaction, builds a Context, calls the repository and only builds queries. */
const cleanService = 'e.app.runInTransaction((txApp) => { const ctx = createContext(txApp); const { db } = ctx; repo.save(ctx, data); db.select(POSTS.id).from(POSTS).where(POSTS.id.eq(id)); });';
/** A service that also runs queries inside and outside the callback. */
const runningService =
  "const outer = createContext(e.app); outer.db.select(POSTS.id).from(POSTS).fetch(); " +
  "e.app.runInTransaction((txApp) => { const ctx = createContext(txApp); const records = ctx.records; ctx.db.select(POSTS.id).from(POSTS).fetch(); records.create(POSTS, data); txApp.findRecordById(POSTS, id); txApp.db().newQuery(sql).execute(); });";
const handler = (body: string) => `routerAdd("POST", "/posts", (e) => { ${body} });`;
const runningErrors = [dbAccess("fetch"), dbAccess("fetch"), dbAccess("create"), dbAccess("findRecordById"), dbAccess("db")];

for (const [name, tester, prefix] of [
  ["ESM", plainTester, esm],
  ["CommonJS", scriptTester, cjs],
] as const) {
  tester.run(`layer-boundaries transactionControl (${name})`, asRule(rule), {
    valid: [
      { filename: service, code: prefix + handler(cleanService), options: txOptions },
      // The repository runs queries under dbAccess, also on a transaction app it is given.
      { filename: repository, code: prefix + "function save(ctx, data) { ctx.records.create(POSTS, data); ctx.db.select(POSTS.id).from(POSTS).fetch(); }", options: txOptions },
      // Without dbAccess only transaction starts are restricted.
      { filename: service, code: prefix + handler(runningService), options: [{ layers: serviceLayers, allow: [{ from: "service", to: ["repository"] }], transactionControl: ["service"] }] },
    ],
    invalid: [
      // Without the option runInTransaction stays database access, as before.
      { filename: service, code: prefix + handler(cleanService), options: withoutTx, errors: [dbAccess("runInTransaction")] },
      // Starting a transaction does not grant database access inside the callback, nor outside it.
      { filename: service, code: prefix + handler(runningService), options: txOptions, errors: runningErrors },
      // A layer not in transactionControl may not start one.
      {
        filename: repository,
        code: prefix + handler(cleanService),
        options: txOptions,
        errors: [{ messageId: "transactionControl", data: { layer: "repository" } }],
      },
      // An alias of the app and of the context, and a configured wrapper's transaction app.
      {
        filename: service,
        code: prefix + handler("const app = e.app; app.runInTransaction((txApp) => { const tx = txApp; const same = createContext(tx); same.records.delete(POSTS, id); }); withTx(app, (tx) => { tx.save(record); createContext(tx).db.deleteFrom(POSTS).allRows().execute(); });"),
        options: txOptions,
        settings: wrapper,
        errors: [dbAccess("delete"), dbAccess("save"), dbAccess("execute")],
      },
    ],
  });
}

pbQuerySourceTester.run("layer-boundaries transactionControl (typed parameters)", asRule(rule), {
  valid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmApp, JsvmContext } from "pb-query/jsvm"; import { createContext } from "pb-query/jsvm"; declare const POSTS: never; function f(app: JsvmApp, repo: { save(ctx: JsvmContext): void }) { app.runInTransaction((txApp) => { repo.save(createContext(txApp)); }); }',
      options: [{ ...txOptions[0], transactionControl: ["typed"] }],
    },
  ],
  invalid: [
    {
      filename: pbQuerySourceFile,
      code: 'import type { JsvmApp, JsvmContext } from "pb-query/jsvm"; declare const POSTS: never; function f(app: JsvmApp, { db, records }: JsvmContext) { app.runInTransaction(() => { db.select(POSTS.id).from(POSTS).fetch(); records.delete(POSTS, "a"); }); }',
      options: [{ ...txOptions[0], transactionControl: ["typed"] }],
      errors: [dbAccess("fetch", "typed"), dbAccess("delete", "typed")],
    },
  ],
});

describe("layer-boundaries transactionControl with no-global-app-in-transaction", () => {
  it("a repository allowed by dbAccess still gets the outer-app diagnostic", () => {
    const linter = new Linter();
    const code =
      'import { createContext } from "pb-query/jsvm"; const outer = createContext($app); ' +
      "$app.runInTransaction((txApp) => { outer.records.create(POSTS, data); createContext(txApp).records.create(POSTS, data); });";
    const messages = linter.verify(
      code,
      [
        {
          files: ["**/*.js"],
          languageOptions: { sourceType: "module", globals: Object.fromEntries(JSVM_GLOBALS.map((name) => [name, "readonly" as const])) },
          plugins: { pb: { rules: { "layer-boundaries": asRule(rule), "no-global-app-in-transaction": asRule(noGlobalAppInTransaction) } } },
          rules: { "pb/layer-boundaries": ["error", { ...txOptions[0], transactionControl: ["service", "repository"] }], "pb/no-global-app-in-transaction": "error" },
        },
      ],
      { filename: repository },
    );
    expect(messages.map((message) => [message.ruleId, message.messageId])).toEqual([["pb/no-global-app-in-transaction", "outerAdapter"]]);
  });
});

const jsvmEntries = 'import { createAuthRecords, createCollections, createRecords, createUnsafeRecords } from "pb-query/jsvm";\n';
const sdkEntries = 'import { createAuth, createBatch, createCollections, createFiles, createRealtime, createRecords } from "pb-query/sdk";\n';
const inService = { filename: file("app/service/posts.js"), options };
const access = (method: string) => ({ messageId: "dbAccess", data: { layer: "service", method, allowed: "data" }, line: 2, column: 1 });

plainTester.run("layer-boundaries (pb-query entries)", asRule(rule), {
  valid: [
    { filename: file("app/data/posts.js"), options, code: `${jsvmEntries}createRecords($app).findAll(POSTS); createUnsafeRecords($app).truncate(POSTS); createAuthRecords($app).deleteExpiredMFAs(); createCollections($app).rules(POSTS);` },
    { filename: file("app/data/posts.js"), options, code: `${sdkEntries}createBatch(pb).delete(POSTS, id).send(); createAuth(pb).authRefresh(USERS); createFiles(pb).token(); createRealtime(pb).unsubscribe(POSTS); createCollections(pb).fetchAll();` },
    // Creating an adapter, building a query, a batch or a Record, and changing a Record in memory access nothing.
    { ...inService, code: `${jsvmEntries}const records = createRecords($app); records.from(POSTS).expand(POSTS.author, options); records.load(POSTS, records.build(POSTS, data), data); createUnsafeRecords($app).hide(POSTS, post, POSTS.title); createAuthRecords($app); createCollections($app);` },
    { ...inService, code: `${sdkEntries}createBatch(pb).create(POSTS, data).update(POSTS, id, data).upsert(POSTS, data).delete(POSTS, id); createFiles(pb).url(POSTS, id, POSTS.cover, name); createAuth(pb); createRealtime(pb); createCollections(pb);` },
  ],
  invalid: [
    ...[
      ["createRecords", "findById(POSTS, id)"],
      ["createRecords", "expand(POSTS, post, [POSTS.author])"],
      ["createRecords", "canAccess(post, info, rule)"],
      ["createRecords", "save(POSTS, post)"],
      ["createAuthRecords", "findAllOTPsByRecord(USERS, user)"],
      ["createAuthRecords", "deleteAllAuthOriginsByRecord(USERS, user)"],
      ["createCollections", "get(POSTS)"],
      ["createUnsafeRecords", "saveNoValidate(POSTS, post)"],
      ["createUnsafeRecords", "truncate(POSTS)"],
    ].map(([factory, call = ""]) => ({ ...inService, code: `${jsvmEntries}${factory}($app).${call};`, errors: [access(call.slice(0, call.indexOf("(")))] })),
    ...[
      ["createRecords", "deleteWithResult(POSTS, id)"],
      ["createAuth", "authWithPassword(USERS, email, password)"],
      ["createAuth", "listAuthMethods(USERS)"],
      ["createBatch", "send()"],
      ["createFiles", "token()"],
      ["createRealtime", "subscribe(POSTS, id, callback)"],
      ["createRealtime", "unsubscribe(POSTS)"],
      ["createCollections", "rules(POSTS)"],
      ["createCollections", "getFirstListItem(filter)"],
    ].map(([factory, call = ""]) => ({ ...inService, code: `${sdkEntries}${factory}(pb).${call};`, errors: [access(call.slice(0, call.indexOf("(")))] })),
  ],
});
