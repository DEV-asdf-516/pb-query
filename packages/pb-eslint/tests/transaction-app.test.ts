import { appProvenance, type RuleContext } from "../src/api/index.js";
import { createRule } from "../src/rules/create-rule.js";
import rule from "../src/rules/no-global-app-in-transaction.js";
import { asRule, jsvmTester, scriptTester } from "./rule-tester.js";

// Goal 6.1 and 6.2: no-global-app-in-transaction judges by the app a run executes on, the same for ESM and CommonJS.

const esm = 'import { createContext, createDbx, prepareDbxExp } from "pb-query/jsvm"; import { createRecords as sdkRecords } from "pb-query/sdk"; import { select } from "pb-query/sql";\n';
const cjs = 'const { createContext, createDbx, prepareDbxExp } = require("pb-query/jsvm"); const sdkRecords = require("pb-query/sdk").createRecords; const { select } = require("pb-query/sql");\n';

/** Outer values: a context, its adapters, a select and a write built on $app. */
const outerValues =
  "const outer = createContext($app); const { db, records } = outer; " +
  "const outside = createDbx($app).select(POSTS.id).from(POSTS); const remove = createDbx($app).deleteFrom(POSTS).where(POSTS.id.eq(id)); " +
  "const list = createContext($app).records.from(POSTS); const repository = { save(ctx, data) { return ctx; } };\n";
const inTx = (body: string) => `${outerValues}$app.runInTransaction((txApp) => { ${body} });`;

type Case = { name: string; code: string; settings?: Record<string, unknown> };
type Invalid = Case & { errors: { messageId: string; data?: Record<string, string> }[] };

const query = (method: string) => ({ messageId: "outerQuery", data: { method } });
const adapter = { messageId: "outerAdapter" };
const app = { messageId: "outerApp" };
const wrapper = { "pb-eslint": { transactionWrappers: [{ name: "withTx", callbackArg: 1 }] } };

const valid: Case[] = [
  // 6.1: a Context of a txApp alias, destructured or passed to a repository.
  { name: "txApp alias context", code: inTx("const alias = txApp; const ctx = createContext(alias); const { db: own, records: mine } = ctx; repository.save(ctx, data); own.select(POSTS.id).from(POSTS).fetch(); mine.create(POSTS, data);") },
  // 6.1: using outer queries without running them.
  { name: ".query, compile() and pure DSL", code: inTx("createDbx(txApp).deleteFrom(POSTS).where(POSTS.id.in(outside.query)).execute(); log(outside.query.compile(), remove.compile()); select(POSTS.id).from(POSTS).compile();") },
  // 6.1: a detached SELECT method fails when called, unlike a detached write execute.
  { name: "detached select method", code: inTx("const { fetch: read } = outside; read();") },
  // 6.1: the left union member decides where the union runs.
  { name: "inner-left union", code: inTx("const inside = createDbx(txApp).select(POSTS.id).from(POSTS); inside.union(outside).fetch(); inside.unionAll(outside).fetchFirst();") },
  // 6.1: a fixed prepared plan bound with $dbx and run by txApp.
  {
    name: "prepared plan on txApp",
    code: `const plan = prepareDbxExp(POSTS, POSTS.id.eq(param.text("id")), "p"); $app.runInTransaction((txApp) => { txApp.recordQuery(POSTS.name).andWhere(plan.bind($dbx, { id })).all(rows); });`,
  },
  // 6.1: e.app = txApp followed by e.next().
  { name: "e.next() after e.app = txApp", code: "onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; createContext(e.app).records.create(POSTS, data); e.next(); }); });" },
  // 6.2: same-file helper arguments and returns bound to txApp.
  { name: "helper return", code: "function contextOf(app) { return createContext(app); } $app.runInTransaction((txApp) => { contextOf(txApp).records.create(POSTS, data); const ctx = contextOf(txApp); ctx.db.select(POSTS.id).from(POSTS).fetch(); });" },
  { name: "helper argument", code: "$app.runInTransaction((txApp) => { const save = (target) => createContext(target).records.create(POSTS, data); save(txApp); });" },
  // 6.2: a transaction wrapper's app.
  { name: "wrapper", code: 'withTx($app, (tx) => { const ctx = createContext(tx); tx.runInTransaction((inner) => { ctx.records.create(POSTS, data); }); });', settings: wrapper },
  // 6.2: a conditional reassignment that mixes txApp and the outer app is unknown, not reported.
  { name: "mixed conditional reassignment", code: "let ctx = createContext($app); $app.runInTransaction((txApp) => { if (retry) ctx = createContext(txApp); ctx.records.create(POSTS, data); });" },
  // 6.2: a reassignment that always runs before the use leaves only the transaction app reaching it.
  { name: "use after reassignment to txApp", code: "let ctx = createContext($app); $app.runInTransaction((txApp) => { ctx = createContext(txApp); ctx.records.create(POSTS, data); });" },
  // 6.2: shadowing a parameter in a nested helper.
  { name: "shadowing helper parameter", code: inTx("const run = (outside) => outside.fetch(); run(createDbx(txApp).select(POSTS.id).from(POSTS));") },
  // SDK and unrelated objects with the same methods.
  { name: "SDK", code: "const remote = sdkRecords(pb); const posts = remote.from(POSTS); $app.runInTransaction((txApp) => { remote.from(POSTS).getOne(id); posts.fetchAll(); });" },
  { name: "unrelated object", code: "const job = makeJob($app); const target = makeApp(); $app.runInTransaction((txApp) => { job.fetch(); job.execute(); const { execute } = job; execute(); createContext(target).records.create(POSTS, data); });" },
];

const invalid: Invalid[] = [
  // 6.1: an outer Context passed to a repository, and its db and records.
  { name: "outer context to repository", code: inTx("repository.save(outer, data);"), errors: [adapter] },
  { name: "outer db and records", code: inTx("db.select(POSTS.id).from(POSTS).fetch(); records.create(POSTS, data);"), errors: [adapter, adapter] },
  // 6.1: a new Context created inside from an outer app alias.
  {
    name: "context from outer app alias",
    code: 'routerAdd("POST", "/x", (e) => { const outerApp = e.app; e.app.runInTransaction((txApp) => { const ctx = createContext(outerApp); ctx.records.create(POSTS, data); }); });',
    errors: [app],
  },
  // 6.1: outer builders run through intermediate builders and aliases.
  {
    name: "outer builder runs",
    code: inTx("outside.where(POSTS.id.eq(id)).fetch(); const same = outside; same.fetchFirst(); same.fetchOne(); list.fetchAll(); list.fetchPage(1, 20); remove.execute();"),
    errors: [query("fetch"), query("fetchFirst"), query("fetchOne"), query("fetchAll"), query("fetchPage"), query("execute")],
  },
  // 6.1: a detached write execute.
  { name: "detached execute", code: inTx("const { execute: run } = remove; run(); const again = remove.execute; again();"), errors: [query("execute"), query("execute")] },
  { name: "detached execute taken outside", code: `${outerValues}const { execute: run } = remove; $app.runInTransaction((txApp) => { run(); });`, errors: [query("execute")] },
  // 6.1: an outer-left union, union and unionAll.
  {
    name: "outer-left union",
    code: inTx("const inside = createDbx(txApp).select(POSTS.id).from(POSTS); outside.union(inside).fetch(); outside.unionAll(inside).fetch();"),
    errors: [query("fetch"), query("fetch")],
  },
  // 6.1: a prepared plan run through the outer app.
  {
    name: "prepared plan on the outer app",
    code: `const plan = prepareDbxExp(POSTS, POSTS.id.eq(param.text("id")), "p"); const base = $app; $app.runInTransaction((txApp) => { base.recordQuery(POSTS.name).andWhere(plan.bind($dbx, { id })).all(rows); });`,
    errors: [app],
  },
  // 6.1: a Context made before e.app = txApp keeps the outer app.
  {
    name: "context made before the reassignment",
    code: "onRecordCreateRequest((e) => { const ctx = createContext(e.app); e.app.runInTransaction((txApp) => { e.app = txApp; ctx.records.create(POSTS, data); e.next(); }); });",
    errors: [adapter],
  },
  // 6.2: helper returns and arguments of the outer app.
  { name: "helper return of the outer app", code: "function contextOf(app) { return createContext(app); } const ctx = contextOf($app); $app.runInTransaction((txApp) => { ctx.records.create(POSTS, data); });", errors: [adapter] },
  { name: "helper parameter bound to an outer context", code: "function work(ctx) { $app.runInTransaction((txApp) => { ctx.records.create(POSTS, data); }); } work(createContext($app));", errors: [adapter] },
  // 6.2: app aliases.
  { name: "outer app alias", code: "const base = $app; $app.runInTransaction((txApp) => { base.save(record); createContext(base).records.create(POSTS, data); });", errors: [app, app] },
  // 6.2: nested functions.
  { name: "nested functions", code: inTx("[1].forEach(() => outer.records.create(POSTS, data)); function inner() { return remove.execute(); } inner();"), errors: [adapter, query("execute")] },
  // 6.2: a wrapper's own transaction does not cover an outer context.
  { name: "wrapper with outer context", code: "const outer = createContext($app); withTx($app, (tx) => { tx.runInTransaction((inner) => { outer.records.create(POSTS, data); }); });", settings: wrapper, errors: [adapter] },
  // 6.2: conditional reassignment whose every value is outer.
  {
    name: "all-outer conditional reassignment",
    code: 'routerAdd("POST", "/x", (e) => { let ctx = createContext($app); if (retry) ctx = createContext(e.app); const target = retry ? $app : e.app; e.app.runInTransaction((txApp) => { ctx.records.create(POSTS, data); createContext(target).records.create(POSTS, data); }); });',
    errors: [adapter, app],
  },
  // 6.2: a let Context used on the outer app before it is reassigned to the transaction app.
  {
    name: "use before reassignment to txApp",
    code: "let ctx = createContext($app); $app.runInTransaction((txApp) => { ctx.records.create(POSTS, data); ctx = createContext(txApp); });",
    errors: [adapter],
  },
  // 6.2: loops.
  { name: "loop", code: inTx("for (const id of ids) { outer.records.delete(POSTS, id); outside.fetch(); }"), errors: [adapter, query("fetch")] },
  // 6.2: a shadowing declaration in another scope hides only there.
  {
    name: "shadowing",
    code: "const ctx = createContext($app); $app.runInTransaction((txApp) => { { const ctx = createContext(txApp); ctx.records.create(POSTS, data); } ctx.records.create(POSTS, data); });",
    errors: [adapter],
  },
];

const withPrefix = (prefix: string) => ({
  valid: valid.map((test) => ({ ...test, code: prefix + test.code })),
  invalid: invalid.map((test) => ({ ...test, code: prefix + test.code })),
});

jsvmTester.run("no-global-app-in-transaction (executing app, ESM)", asRule(rule), withPrefix(esm));
scriptTester.run("no-global-app-in-transaction (executing app, CommonJS)", asRule(rule), withPrefix(cjs));

/** Reports appProvenance of the argument of every probe(...) call. */
const probe = createRule({
  name: "probe",
  meta: { type: "problem", docs: { description: "appProvenance probe" }, schema: [], messages: { origin: "{{app}}" } },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const arg = node.arguments[0];
        if (node.callee.type !== "Identifier" || node.callee.name !== "probe" || arg === undefined) return;
        context.report({ node, messageId: "origin", data: { app: appProvenance(context as unknown as RuleContext, arg) } });
      },
    };
  },
});

const provenance = (app: string) => [{ messageId: "origin", data: { app } }];

jsvmTester.run("appProvenance", asRule(probe), {
  valid: [],
  invalid: [
    { code: `${esm}$app.runInTransaction((txApp) => { probe(createContext(txApp).db.select(POSTS.id)); });`, errors: provenance("tx") },
    { code: `${esm}${outerValues}$app.runInTransaction((txApp) => { probe(outside.where(c)); });`, errors: provenance("outer") },
    // A same-file helper that always runs between the reassignment and the use replaces it when its value is known.
    { code: `${esm}let ctx = createContext($app); const reset = (app) => { ctx = createContext(app); }; $app.runInTransaction((txApp) => { ctx = createContext(txApp); reset($app); probe(ctx); });`, errors: provenance("outer") },
    // Without a call between the reassignment and the use no helper can run.
    { code: `${esm}let ctx = createContext($app); const reset = (app) => { ctx = createContext(app); }; $app.runInTransaction((txApp) => { ctx = createContext(txApp); probe(ctx); });`, errors: provenance("tx") },
    // Reaching values of different apps, and a value of an unknown function, are unknown rather than safe.
    { code: `${esm}let ctx = createContext($app); $app.runInTransaction((txApp) => { if (retry) ctx = createContext(txApp); probe(ctx); });`, errors: provenance("unknown") },
    { code: `${esm}$app.runInTransaction((txApp) => { probe(createContext(makeApp())); });`, errors: provenance("unknown") },
  ],
});

// The state space of a helper write between an assignment and a use: what the helper writes x how it is called between x nesting.
const WRITES: Record<string, string> = { outer: "createContext($app)", tx: "createContext(txApp)", unknown: "createContext(makeApp())" };
const CALLS: Record<string, string> = { always: "reset();", conditional: "if (retry) reset();", never: "" };

/** reset() written through `levels` helpers that call each other: the innermost writes, the outermost is called. */
function helperChain(write: string, levels: number): string {
  const name = (level: number) => (level === levels ? "reset" : `h${level}`);
  let code = `const ${name(0)} = () => { ctx = ${write}; };`;
  for (let level = 1; level <= levels; level++) code += ` const ${name(level)} = () => { ${name(level - 1)}(); };`;
  return code;
}

function matrix(prefix: string) {
  const invalid: { code: string; errors: ReturnType<typeof provenance> }[] = [];
  const probeCase = (initial: string, write: string, call: string, levels: number, expected: string) =>
    invalid.push({
      code: `${prefix}let ctx = ${initial}; $app.runInTransaction((txApp) => { ${helperChain(write, levels)} ctx = createContext(txApp); ${call} probe(ctx); });`,
      errors: provenance(expected),
    });
  const mix = (left: string, right: string) => (left === right ? left : "unknown");
  for (const [writes, write] of Object.entries(WRITES)) {
    for (const [calls, call] of Object.entries(CALLS)) {
      for (const levels of [0, 1, 3, 4]) {
        // The reassignment before the helper is a txApp Context; a helper that never runs leaves it, a conditional one adds its own value.
        const expected = calls === "always" ? writes : calls === "never" ? "tx" : mix("tx", writes);
        probeCase("createContext($app)", write, call, levels, expected);
      }
      // Past the nesting cap the helper's value is not followed: it can still run, so the reaching values differ.
      const past = calls === "never" ? "tx" : mix("tx", writes);
      probeCase("createContext($app)", write, call, 5, writes === "tx" || calls === "never" ? past : "unknown");
    }
  }
  // A call after the use, an awaited call and a function declaration helper.
  invalid.push({
    code: `${prefix}let ctx = createContext($app); $app.runInTransaction((txApp) => { const reset = () => { ctx = createContext($app); }; ctx = createContext(txApp); probe(ctx); reset(); });`,
    errors: provenance("tx"),
  });
  invalid.push({
    code: `${prefix}let ctx = createContext($app); $app.runInTransaction(async (txApp) => { async function reset() { ctx = createContext($app); } ctx = createContext(txApp); await reset(); probe(ctx); });`,
    errors: provenance("outer"),
  });
  // A helper that calls itself is not followed either.
  invalid.push({
    code: `${prefix}let ctx = createContext($app); $app.runInTransaction((txApp) => { const reset = () => { ctx = createContext($app); reset(); }; ctx = createContext(txApp); reset(); probe(ctx); });`,
    errors: provenance("unknown"),
  });
  // A helper reached more than once is not recursion: every call of it is followed, directly, nested and from two helpers.
  const repeated = (helpers: string, call: string, expected: string, write = "createContext($app)") =>
    invalid.push({
      code: `${prefix}let ctx = createContext($app); $app.runInTransaction((txApp) => { const reset = () => { ctx = ${write}; }; ${helpers} ctx = createContext(txApp); ${call} probe(ctx); });`,
      errors: provenance(expected),
    });
  repeated("", "reset(); reset();", "outer");
  repeated("", "reset(); reset(); reset();", "outer");
  repeated("const twice = () => { reset(); reset(); };", "twice();", "outer");
  repeated("const twice = () => { reset(); reset(); reset(); };", "twice();", "outer");
  repeated("const h1 = () => { reset(); }; const h2 = () => { reset(); };", "h1(); h2();", "outer");
  repeated("const h1 = () => { reset(); }; const h2 = () => { reset(); h1(); };", "h2();", "outer");
  repeated("const h1 = () => { reset(); reset(); }; const h2 = () => { h1(); h1(); };", "h2(); h2();", "outer");
  repeated("const twice = () => { reset(); reset(); };", "if (retry) twice();", "unknown");
  repeated("const twice = () => { reset(); reset(); };", "if (retry) twice();", "unknown", "createContext(makeApp())");
  repeated("const twice = () => { reset(); reset(); };", "twice();", "unknown", "createContext(makeApp())");
  // Real recursion, direct and mutual, is not followed.
  invalid.push({
    code: `${prefix}let ctx = createContext($app); $app.runInTransaction((txApp) => { const a = () => { ctx = createContext($app); b(); }; const b = () => { a(); }; ctx = createContext(txApp); a(); probe(ctx); });`,
    errors: provenance("unknown"),
  });
  // A helper that escapes as a value can run at any time.
  invalid.push({
    code: `${prefix}let ctx = createContext($app); $app.runInTransaction((txApp) => { const reset = () => { ctx = createContext($app); }; later(reset); ctx = createContext(txApp); reset(); probe(ctx); });`,
    errors: provenance("unknown"),
  });
  return { valid: [], invalid };
}

jsvmTester.run("appProvenance of a helper write (ESM)", asRule(probe), matrix(esm));
scriptTester.run("appProvenance of a helper write (CommonJS)", asRule(probe), matrix(cjs));

const entries = {
  ESM: 'import { createAuthRecords, createCollections, createRecords, createUnsafeRecords } from "pb-query/jsvm"; import * as sdk from "pb-query/sdk";\n',
  CommonJS: 'const { createAuthRecords, createCollections, createRecords, createUnsafeRecords } = require("pb-query/jsvm"); const sdk = require("pb-query/sdk");\n',
};
const outerEntries =
  "const auths = createAuthRecords($app); const live = createCollections($app); const unsafe = createUnsafeRecords($app); const ids = createRecords($app).select(POSTS.id); " +
  "const auth = sdk.createAuth(pb); const batch = sdk.createBatch(pb); const files = sdk.createFiles(pb); const realtime = sdk.createRealtime(pb); const remote = sdk.createCollections(pb);\n";
const run = (body: string) => `${outerEntries}$app.runInTransaction((txApp) => { ${body} });`;

for (const [form, load] of Object.entries(entries)) {
  (form === "ESM" ? jsvmTester : scriptTester).run(`no-global-app-in-transaction (pb-query entries, ${form})`, asRule(rule), {
    valid: [
      load + run("createAuthRecords(txApp).deleteExpiredMFAs(); createCollections(txApp).rules(POSTS); createUnsafeRecords(txApp).truncate(POSTS); createRecords(txApp).select(POSTS.id).findById(POSTS, id); createRecords(txApp).save(POSTS, post);"),
      // The entries of pb-query/sdk talk to the Record API.
      load + run("auth.authRefresh(USERS); batch.delete(POSTS, id).send(); files.token(); realtime.unsubscribe(POSTS); remote.fetchAll(); remote.get(POSTS);"),
    ],
    invalid: [
      { code: load + run("auths.deleteExpiredMFAs();"), errors: [{ ...adapter, line: 3, column: 36 }] },
      { code: load + run("live.rules(POSTS);"), errors: [{ ...adapter, line: 3, column: 36 }] },
      { code: load + run("unsafe.truncate(POSTS); repository.save(unsafe);"), errors: [adapter, adapter] },
      // A select step built outside runs its finders outside.
      { code: load + run("ids.findById(POSTS, id); ids.findByIds(POSTS, [id]);"), errors: [query("findById"), query("findByIds")] },
      { code: load + run("createUnsafeRecords($app).saveNoValidate(POSTS, post);"), errors: [{ messageId: "globalApp" }] },
    ],
  });
}
