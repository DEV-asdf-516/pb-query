import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { JSVM_GLOBALS } from "../src/configs/jsvm-globals.js";
import plugin from "../src/index.js";

// Goal sections 5-9 as one plain-data case set, linted by the current rules and compared with the diagnostics the rule
// sources of commit 42683cc gave for the same set (baseline fixture), and under the 0.3.0-equivalent and the new settings.
//
// The baseline was recorded once from those sources extracted into a temporary directory:
//   git archive 42683cc packages/pb-eslint/src | tar -x -C <dir>   (with <dir>/node_modules linked to the workspace's)
//   PB_ESLINT_BASELINE_SOURCE=<dir>/packages/pb-eslint/src npx vitest run tests/config-comparison.test.ts

/** `settings` is the case's settings["pb-eslint"], given to both rule versions. */
type Case = { name: string; file: string; sourceType: "script" | "module"; code: string; settings?: Record<string, unknown> };

const packageDir = fileURLToPath(new URL("../", import.meta.url));
const baselineFile = join(packageDir, "tests/fixtures/config-comparison/baseline-42683cc.json");

const ESM = 'import { createContext, createDbx, createRecords, createRecordSql, prepareDbxExp } from "pb-query/jsvm"; import { select } from "pb-query/sql";\n';
const OUTER =
  "const outer = createContext($app); const { db, records } = outer; " +
  "const outside = createDbx($app).select(POSTS.id).from(POSTS).limit(10); const remove = createDbx($app).deleteFrom(POSTS).where(POSTS.id.eq(id)); " +
  "const list = createContext($app).records.from(POSTS); const repository = { save(ctx, data) { return ctx; } };\n";
const inTx = (body: string) => `${ESM}${OUTER}$app.runInTransaction((txApp) => { ${body} });\n`;

/** The goal 5.2 hook; `load` binds make and repository inside the handler. */
const hook = (load: string) => `routerAdd("POST", "/example", (e) => {
  ${load}
  const data = { title: "example" };
  const outer = make(e.app);
  e.app.runInTransaction((txApp) => {
    repository.save(outer, data);
    repository.save(make(txApp), data);
  });
  return e.json(200, { ok: true });
});
`;

const SERVICE_ESM = 'import { createContext } from "pb-query/jsvm"; import * as repo from "../repository/posts.js";\n';
const handler = (body: string) => `${SERVICE_ESM}routerAdd("POST", "/posts", (e) => { ${body} });\n`;
const POSTS_A = `${ESM}const a = createDbx($app).select(POSTS.id).from(POSTS); const b = createDbx($app).select(POSTS.id).from(POSTS);\n`;

const CASES: readonly Case[] = [
  // 5: provenance through ESM imports, CommonJS require and local bundles.
  { name: "5.2 hook, local bundle", file: "pb_hooks/bundle.pb.js", sourceType: "script", code: hook("const { createContext: make, repository } = require(`${__hooks}/lib/posts.js`);") },
  { name: "5.2 hook, require destructuring", file: "pb_hooks/require.pb.js", sourceType: "script", code: hook('const { createContext: make } = require("pb-query/jsvm"); const repository = { save() {} };') },
  {
    name: "5.1 require object alias and require(...).member",
    file: "pb_hooks/alias.pb.js",
    sourceType: "script",
    code: 'const q = require("pb-query/jsvm"); const alias = q;\nrouterAdd("GET", "/x", (e) => {\n  const outside = alias.createDbx(e.app).select(POSTS.id).from(POSTS);\n  const ctx = require("pb-query/jsvm").createContext(e.app);\n  e.app.runInTransaction((txApp) => { outside.fetch(); ctx.records.create(POSTS, data); });\n  for (const id of ids) ctx.records.from(POSTS).getOne(id);\n});\n',
  },
  {
    name: "5.1 ESM named, renamed and namespace imports",
    file: "src/imports.js",
    sourceType: "module",
    code: 'import { createDbx } from "pb-query/jsvm"; import { createContext as make } from "pb-query/jsvm"; import * as pbq from "pb-query/jsvm";\nfor (const id of ids) {\n  createDbx($app).select(POSTS.id).from(POSTS).where(POSTS.id.eq(id)).fetchOne();\n  make($app).records.from(POSTS).getOne(id);\n  pbq.createDbx($app).select(POSTS.id).from(POSTS).fetchFirst();\n}\n',
  },
  {
    name: "5.1 SDK createRecords in a transaction",
    file: "pb_hooks/sdk.pb.js",
    sourceType: "script",
    code: 'const { createRecords } = require("pb-query/sdk");\nrouterAdd("POST", "/x", (e) => { const remote = createRecords(pb); e.app.runInTransaction((txApp) => { remote.from(POSTS).getOne(id); }); });\n',
  },
  {
    name: "5.1 shadowed require, same-named function and let alias",
    file: "pb_hooks/unknown.pb.js",
    sourceType: "script",
    code: 'function require(path) { return modules[path]; }\nfunction make(app) { return { db: app }; }\nlet late = other; late = createContext;\nrouterAdd("POST", "/x", (e) => { const own = require("pb-query/jsvm").createContext(e.app); const mine = make(e.app); const later = late(e.app); e.app.runInTransaction((txApp) => { own.records.create(POSTS, data); mine.db.fetch(); later.records.create(POSTS, data); }); });\n',
  },
  // 6.1: the app a run executes on.
  { name: "6.1 outer context to repository and outer adapters", file: "src/tx-adapters.js", sourceType: "module", code: inTx("repository.save(outer, data); db.select(POSTS.id).from(POSTS).limit(1).fetch(); records.create(POSTS, data);") },
  {
    name: "6.1 txApp alias context",
    file: "src/tx-alias.js",
    sourceType: "module",
    code: inTx("const alias = txApp; const ctx = createContext(alias); const { db: own, records: mine } = ctx; repository.save(ctx, data); own.select(POSTS.id).from(POSTS).limit(1).fetch(); mine.create(POSTS, data);"),
  },
  {
    name: "6.1 context from an outer app alias",
    file: "src/tx-outer-alias.js",
    sourceType: "module",
    code: `${ESM}routerAdd("POST", "/x", (e) => { const outerApp = e.app; e.app.runInTransaction((txApp) => { const ctx = createContext(outerApp); ctx.records.create(POSTS, data); }); });\n`,
  },
  {
    name: "6.1 outer builder runs through builders and aliases",
    file: "src/tx-runs.js",
    sourceType: "module",
    code: inTx("outside.where(POSTS.id.eq(id)).fetch(); const same = outside; same.fetchFirst(); same.fetchOne(); list.fetchAll(); list.fetchPage(1, 20); remove.execute();"),
  },
  { name: "6.1 detached write execute", file: "src/tx-detached.js", sourceType: "module", code: inTx("const { execute: run } = remove; run(); const { fetch: read } = outside; read();") },
  {
    name: "6.1 .query, compile() and pure DSL",
    file: "src/tx-build.js",
    sourceType: "module",
    code: inTx("createDbx(txApp).deleteFrom(POSTS).where(POSTS.id.in(outside.query)).execute(); log(outside.query.compile(), remove.compile()); select(POSTS.id).from(POSTS).compile();"),
  },
  {
    name: "6.1 union direction",
    file: "src/tx-union.js",
    sourceType: "module",
    code: inTx("const inside = createDbx(txApp).select(POSTS.id).from(POSTS).limit(10); inside.union(outside).limit(5).fetch(); outside.union(inside).limit(5).fetch(); outside.unionAll(inside).limit(5).fetch();"),
  },
  {
    name: "6.1 prepared plan on txApp and on the outer app",
    file: "src/tx-plan.js",
    sourceType: "module",
    code: `${ESM}const plan = prepareDbxExp(POSTS, POSTS.id.eq(param.text("id")), "p"); const base = $app;\n$app.runInTransaction((txApp) => { txApp.recordQuery(POSTS.name).andWhere(plan.bind($dbx, { id })).limit(1).all(rows); base.recordQuery(POSTS.name).andWhere(plan.bind($dbx, { id })).limit(1).all(rows); });\n`,
  },
  {
    name: "6.1 e.app = txApp then e.next()",
    file: "src/tx-next.js",
    sourceType: "module",
    code: `${ESM}onRecordCreateRequest((e) => { const before = createContext(e.app); e.app.runInTransaction((txApp) => { e.app = txApp; createContext(e.app).records.create(POSTS, data); before.records.create(POSTS, data); e.next(); }); });\n`,
  },
  // 6.2: helpers, nested functions, conditional reassignment, loops and shadowing.
  {
    name: "6.2 helper return and argument",
    file: "src/tx-helpers.js",
    sourceType: "module",
    code: `${ESM}function contextOf(app) { return createContext(app); } const kept = contextOf($app);\n$app.runInTransaction((txApp) => { contextOf(txApp).records.create(POSTS, data); kept.records.create(POSTS, data); });\n`,
  },
  {
    name: "6.2 conditional reassignment, loop and shadowing",
    file: "src/tx-flow.js",
    sourceType: "module",
    code: `${ESM}let mixed = createContext($app); let outerOnly = createContext($app); if (retry) outerOnly = createContext($app); const ctx = createContext($app);\n$app.runInTransaction((txApp) => {\n  if (retry) mixed = createContext(txApp);\n  mixed.records.create(POSTS, data);\n  outerOnly.records.create(POSTS, data);\n  for (const id of ids) { const ctx = createContext(txApp); ctx.records.delete(POSTS, id); }\n  ctx.records.create(POSTS, data);\n});\n`,
  },
  {
    name: "6.2 transaction wrapper",
    file: "src/tx-wrapper.js",
    sourceType: "module",
    code: `${ESM}const outer = createContext($app);\nwithTx($app, (tx) => { const ctx = createContext(tx); tx.runInTransaction((inner) => { ctx.records.create(POSTS, data); outer.records.create(POSTS, data); }); });\n`,
    settings: { transactionWrappers: [{ name: "withTx", callbackArg: 1 }] },
  },
  { name: "6.2 nested functions", file: "src/tx-nested.js", sourceType: "module", code: inTx("[1].forEach(() => outer.records.create(POSTS, data)); function inner() { return remove.execute(); } inner();") },
  {
    name: "6.2 unrelated object with same-named methods",
    file: "src/tx-unrelated.js",
    sourceType: "module",
    code: "const job = makeJob($app);\n$app.runInTransaction((txApp) => { job.fetch(); job.execute(); const { execute } = job; execute(); });\n",
  },
  // 7: transaction control in a service, database access in the repository.
  {
    name: "7 service starts a transaction and only builds",
    file: "app/service/clean.js",
    sourceType: "module",
    code: handler("e.app.runInTransaction((txApp) => { const ctx = createContext(txApp); repo.save(ctx, data); ctx.db.select(POSTS.id).from(POSTS).where(POSTS.id.eq(id)); });"),
  },
  {
    name: "7 service runs queries",
    file: "app/service/running.js",
    sourceType: "module",
    code: handler("e.app.runInTransaction((txApp) => { const ctx = createContext(txApp); ctx.db.select(POSTS.id).from(POSTS).limit(1).fetch(); ctx.records.create(POSTS, data); txApp.findRecordById(POSTS, id); });"),
  },
  {
    name: "7 repository runs queries and starts a transaction",
    file: "app/repository/posts.js",
    sourceType: "module",
    code: `${ESM}export function save(ctx, data) { ctx.records.create(POSTS, data); }\nrouterAdd("POST", "/x", (e) => { e.app.runInTransaction((txApp) => { createContext(txApp).records.create(POSTS, data); }); });\n`,
  },
  // 8 and 9: final result bounds of pb-query selects and Record adapters.
  { name: "9.1 limit on the first union member", file: "src/bound-first.js", sourceType: "module", code: `${POSTS_A}a.limit(5).unionAll(b).fetch();\n` },
  { name: "9.1 limit on the compound", file: "src/bound-compound.js", sourceType: "module", code: `${POSTS_A}a.unionAll(b).limit(5).fetch();\n` },
  { name: "9.1 discarded limit and filter only", file: "src/bound-discarded.js", sourceType: "module", code: `${POSTS_A}a.limit(5);\na.fetch();\na.where(POSTS.author.eq(userId)).fetch();\n` },
  { name: "9.1 limit 0 and a negative limit", file: "src/bound-zero.js", sourceType: "module", code: `${POSTS_A}a.limit(0).fetch();\nb.limit(-1).fetch();\n` },
  { name: "9.1 fetchFirst and fetchOne", file: "src/bound-single.js", sourceType: "module", code: `${POSTS_A}a.fetchFirst();\nb.fetchOne();\n` },
  {
    name: "9.1 Record adapters without a limit",
    file: "src/bound-records.js",
    sourceType: "module",
    code: `${ESM}const records = createRecords($app);\nrecords.from(POSTS).fetchPage(1, 0);\nrecords.from(POSTS).fetchAll();\ncreateRecordSql($app, $dbx).from(POSTS).limit(-1).fetchFirst();\ncreateRecordSql($app).from(POSTS).fetch();\n`,
  },
];

const PRESETS = ["recommended", "strict", "layers"] as const;
type Preset = (typeof PRESETS)[number];
type Baseline = Record<Preset, Record<string, string[]>>;

const LAYERS = [
  { name: "service", files: ["app/service/**"] },
  { name: "repository", files: ["app/repository/**"] },
];
/** layer-boundaries options valid for both rule versions (0.3.0-equivalent: no transactionControl). */
const LAYER_OPTIONS = { layers: LAYERS, allow: [{ from: "service", to: ["repository"] }], dbAccess: ["repository"] };
/** The new settings: a module mapping for the local bundle and transactionControl for services. */
const NEW_SETTINGS = { modules: [{ require: "/lib/posts.js", exports: { createContext: { source: "pb-query/jsvm", name: "createContext" } } }] };
const NEW_LAYER_OPTIONS = { ...LAYER_OPTIONS, transactionControl: ["service"] };

type AnyPlugin = { configs: { recommended: unknown[]; strict: unknown[] } };

/** recommended and strict as shipped; layers is layer-boundaries alone, which no preset enables. */
function presetConfigs(rules: AnyPlugin, preset: Preset, layerOptions: object): Linter.Config[] {
  if (preset === "recommended") return rules.configs.recommended as Linter.Config[];
  if (preset === "strict") return rules.configs.strict as Linter.Config[];
  return [{ plugins: { pb: rules as never }, rules: { "pb/layer-boundaries": ["error", layerOptions] } }];
}

/** Diagnostics as `line:column ruleId/messageId`, in report order. */
function lint(rules: AnyPlugin, preset: Preset, test: Case, config: { settings?: Record<string, unknown>; layerOptions?: object } = {}): string[] {
  const configs: Linter.Config[] = [
    ...presetConfigs(rules, preset, config.layerOptions ?? LAYER_OPTIONS),
    {
      languageOptions: { ecmaVersion: "latest" as const, sourceType: test.sourceType, globals: Object.fromEntries(JSVM_GLOBALS.map((name) => [name, "readonly" as const])) },
      settings: { "pb-eslint": { ...test.settings, ...config.settings } },
    },
  ];
  const messages = new Linter({ cwd: packageDir }).verify(test.code, configs, join(packageDir, test.file));
  return messages.map((message) => `${message.line}:${message.column} ${message.ruleId ?? "fatal"}/${message.messageId ?? message.message}`);
}

const lintAll = (rules: AnyPlugin): Baseline =>
  Object.fromEntries(PRESETS.map((preset) => [preset, Object.fromEntries(CASES.map((test) => [test.name, lint(rules, preset, test)]))])) as Baseline;

/** Entries `preset | case | diagnostic` of `from` that `to` lacks, matched one by one so a duplicate counts. */
function missing(from: Baseline, to: Baseline): string[] {
  const result: string[] = [];
  for (const preset of PRESETS) {
    for (const test of CASES) {
      const left = [...(to[preset][test.name] ?? [])];
      for (const diagnostic of from[preset][test.name] ?? []) {
        const index = left.indexOf(diagnostic);
        if (index === -1) result.push(`${preset} | ${test.name} | ${diagnostic}`);
        else left.splice(index, 1);
      }
    }
  }
  return result;
}

/**
 * Diagnostics the current rules add to the 42683cc baseline under the same settings, each one of LINT-01..04:
 * CommonJS require and namespace provenance (LINT-01), the executing app (LINT-02) and final-result bounds (LINT-04).
 */
const ADDED = [
  // LINT-01 + LINT-02, recommended: provenance through require and the app each run executes on.
  "recommended | 5.2 hook, require destructuring | 6:21 pb/no-global-app-in-transaction/outerAdapter",
  "recommended | 5.1 require object alias and require(...).member | 5:39 pb/no-global-app-in-transaction/outerQuery",
  "recommended | 5.1 require object alias and require(...).member | 5:56 pb/no-global-app-in-transaction/outerAdapter",
  "recommended | 6.1 context from an outer app alias | 2:120 pb/no-global-app-in-transaction/outerApp",
  "recommended | 6.1 detached write execute | 3:69 pb/no-global-app-in-transaction/outerQuery",
  "recommended | 6.1 prepared plan on txApp and on the outer app | 3:120 pb/no-global-app-in-transaction/outerApp",
  "recommended | 6.2 helper return and argument | 3:82 pb/no-global-app-in-transaction/outerAdapter",
  "recommended | 6.2 conditional reassignment, loop and shadowing | 6:3 pb/no-global-app-in-transaction/outerAdapter",
  // The same in strict, plus the shared provenance in no-unbounded-query and no-query-in-loop (LINT-01).
  "strict | 5.2 hook, require destructuring | 6:21 pb/no-global-app-in-transaction/outerAdapter",
  "strict | 5.1 require object alias and require(...).member | 5:39 pb/no-global-app-in-transaction/outerQuery",
  "strict | 5.1 require object alias and require(...).member | 5:39 pb/no-unbounded-query/pbQuerySelectWithoutLimit",
  "strict | 5.1 require object alias and require(...).member | 5:56 pb/no-global-app-in-transaction/outerAdapter",
  "strict | 5.1 require object alias and require(...).member | 6:25 pb/no-query-in-loop/queryInLoop",
  "strict | 5.1 ESM named, renamed and namespace imports | 5:3 pb/no-query-in-loop/queryInLoop",
  "strict | 6.1 context from an outer app alias | 2:120 pb/no-global-app-in-transaction/outerApp",
  "strict | 6.1 detached write execute | 3:69 pb/no-global-app-in-transaction/outerQuery",
  "strict | 6.1 prepared plan on txApp and on the outer app | 3:120 pb/no-global-app-in-transaction/outerApp",
  "strict | 6.2 helper return and argument | 3:82 pb/no-global-app-in-transaction/outerAdapter",
  "strict | 6.2 conditional reassignment, loop and shadowing | 6:3 pb/no-global-app-in-transaction/outerAdapter",
  // LINT-04: the final result bound, negative limits and Record adapters without a limit.
  "strict | 6.1 outer builder runs through builders and aliases | 3:134 pb/no-unbounded-query/recordsWithoutLimit",
  "strict | 9.1 limit on the first union member | 3:1 pb/no-unbounded-query/pbQuerySelectWithoutLimit",
  "strict | 9.1 limit 0 and a negative limit | 4:1 pb/no-unbounded-query/invalidLimit",
  "strict | 9.1 Record adapters without a limit | 3:1 pb/no-unbounded-query/recordsWithoutLimit",
  "strict | 9.1 Record adapters without a limit | 4:1 pb/no-unbounded-query/recordsWithoutLimit",
  "strict | 9.1 Record adapters without a limit | 5:1 pb/no-unbounded-query/invalidLimit",
  "strict | 9.1 Record adapters without a limit | 6:1 pb/no-unbounded-query/recordsWithoutLimit",
];
const REMOVED = [
  // LINT-02: a Context of a configured wrapper's transaction app runs inside the transaction.
  "recommended | 6.2 transaction wrapper | 3:88 pb/no-global-app-in-transaction/outerAdapter",
  "strict | 6.2 transaction wrapper | 3:88 pb/no-global-app-in-transaction/outerAdapter",
  // LINT-04: a negative limit is an invalid argument, not a missing bound.
  "strict | 9.1 limit 0 and a negative limit | 4:1 pb/no-unbounded-query/pbQuerySelectWithoutLimit",
];
/** The modules mapping verifies the local bundle (LINT-01); transactionControl moves runInTransaction out of dbAccess (LINT-03). */
const NEW_ADDED = [
  "recommended | 5.2 hook, local bundle | 6:21 pb/no-global-app-in-transaction/outerAdapter",
  "strict | 5.2 hook, local bundle | 6:21 pb/no-global-app-in-transaction/outerAdapter",
  "layers | 7 repository runs queries and starts a transaction | 3:34 pb/layer-boundaries/transactionControl",
];
const NEW_REMOVED = [
  "layers | 7 service starts a transaction and only builds | 2:38 pb/layer-boundaries/dbAccess",
  "layers | 7 service runs queries | 2:38 pb/layer-boundaries/dbAccess",
];

describe("diagnostics of sections 5-9 compared with the 42683cc rules and between the old and new settings", () => {
  it.runIf(process.env.PB_ESLINT_BASELINE_SOURCE !== undefined)("records the baseline from the 42683cc rule sources", async () => {
    const old = (await import(join(process.env.PB_ESLINT_BASELINE_SOURCE as string, "index.ts"))) as { default: AnyPlugin };
    writeFileSync(baselineFile, `${JSON.stringify(lintAll(old.default), null, 2)}\n`);
  });

  it("lints every case without a parse error, and the baseline holds every case of the set", () => {
    const baseline = JSON.parse(readFileSync(baselineFile, "utf8")) as Baseline;
    for (const preset of PRESETS) {
      expect(Object.keys(baseline[preset]).sort()).toEqual(CASES.map((test) => test.name).sort());
      for (const test of CASES) expect({ preset, name: test.name, fatal: lint(plugin, preset, test).filter((line) => line.includes("fatal")) }).toEqual({ preset, name: test.name, fatal: [] });
    }
  });

  it("differs from the 42683cc rules under the same settings only by the LINT-01..04 diagnostics", () => {
    const baseline = JSON.parse(readFileSync(baselineFile, "utf8")) as Baseline;
    const current = lintAll(plugin);
    expect({ added: missing(current, baseline).sort(), removed: missing(baseline, current).sort() }).toEqual({ added: [...ADDED].sort(), removed: [...REMOVED].sort() });
  });

  it("differs between the 0.3.0-equivalent and the new settings only by what the modules mapping and transactionControl change", () => {
    const old = lintAll(plugin);
    const current = Object.fromEntries(
      PRESETS.map((preset) => [preset, Object.fromEntries(CASES.map((test) => [test.name, lint(plugin, preset, test, { settings: NEW_SETTINGS, layerOptions: NEW_LAYER_OPTIONS })]))]),
    ) as Baseline;
    expect({ added: missing(current, old).sort(), removed: missing(old, current).sort() }).toEqual({ added: [...NEW_ADDED].sort(), removed: [...NEW_REMOVED].sort() });
  });
});
