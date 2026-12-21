// Packs pb-query and pb-eslint, installs each tarball into fresh projects outside the workspace and exercises the
// published shape there (DEC-016). Exits non-zero on the first failing check.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { scanTests } from "../data-api-coverage/src/tests-scan.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const examples = join(root, "examples");
const consumerFixtures = join(root, "tests/package/consumer");
const typeTests = join(root, "packages/pb-query/tests");
const schemaFixture = join(typeTests, "fixtures/pb_schema.json");
const toolVersion = (name) => JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version;
const TOOLS = ["typescript", "esbuild", "eslint"].map((name) => `${name}@${toolVersion(name)}`);
const [TYPESCRIPT, ESBUILD, ESLINT] = TOOLS;
const TYPES_NODE = `@types/node@${toolVersion("@types/node")}`;
/** The SDK version the runtime tests use and the one a consumer installs. */
const SDK_VERSIONS = ["0.29.0", "0.28.1"];
const SDK = `pocketbase@${SDK_VERSIONS[0]}`;
const VITEST = `vitest@${toolVersion("vitest")}`;
const PB_QUERY_EXPORTS = [".", "./filter", "./sql", "./sdk", "./jsvm", "./codegen"];

/** The compiler options consumers use: exactOptionalPropertyTypes off and on under both module resolutions. */
const CONSUMER_OPTIONS = [
  { module: "ESNext", moduleResolution: "Bundler" },
  { module: "NodeNext", moduleResolution: "NodeNext" },
].flatMap((resolution) => [false, true].map((exactOptionalPropertyTypes) => ({ ...resolution, exactOptionalPropertyTypes })));
const optionsName = ({ moduleResolution, exactOptionalPropertyTypes }) => `${moduleResolution}-${exactOptionalPropertyTypes ? "exact" : "loose"}`;

const EXPECTED_ESLINT_HITS = [
  "pb/no-hook-outer-scope:outerReference",
  "pb/no-hook-outer-scope:outerReference",
  "pb/no-node-in-jsvm:nodeModule",
  "pb/no-unsafe-query-interpolation:unsafeInterpolation",
];

// npm run passes workspace settings through npm_* variables; the fresh projects must not inherit them.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.toLowerCase().startsWith("npm_") || ["npm_config_cache", "npm_config_registry", "npm_config_userconfig"].includes(key.toLowerCase()),
  ),
);

function run(command, args, cwd, { allowFailure = false } = {}) {
  try {
    return { status: 0, stdout: execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (error) {
    if (allowFailure && typeof error.status === "number") return { status: error.status, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}\n${error.stdout ?? ""}${error.stderr ?? ""}`, { cause: error });
  }
}

const npm = (args, cwd) => run("npm", [...args, "--no-audit", "--no-fund", "--loglevel=error"], cwd).stdout;
const bin = (dir, name) => join(dir, "node_modules", ".bin", name);

function pack(packageDir, destination) {
  const [result] = JSON.parse(npm(["pack", "--json", "--pack-destination", destination], packageDir));
  const files = result.files.map((file) => file.path);
  assert.ok(!files.some((file) => file.startsWith("src/") || file.startsWith("tests/")), `${result.name} packs sources or tests`);
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  for (const range of Object.values({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    assert.ok(!/^(file|link|workspace):/.test(range), `${result.name} depends on a workspace-only path: ${range}`);
  }
  return { tarball: join(destination, result.filename), files };
}

function newProject(work, name, installs) {
  const dir = join(work, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name, private: true, type: "module" }, null, 2)}\n`);
  npm(["install", ...installs], dir);
  return dir;
}

/** Calls the functions of examples/pb-query/src/sdk.ts on the SDK itself, with stubbed requests. */
const SDK_EXAMPLES_RUN = `
import { strict as assert } from "node:assert";
import PocketBase, { BaseAuthStore } from "pocketbase";
import * as sdk from "./build/src/sdk.js";

const post = { id: "p1", collectionId: "pbc_1125843985", collectionName: "posts", title: "T", body: "B", cover: "c.png", attachments: ["a.txt"], location: { lon: 1, lat: 2 } };
const token = "e30." + Buffer.from(JSON.stringify({ type: "auth", exp: 4102444800 })).toString("base64url") + ".sig";
const listeners = {};
globalThis.EventSource = class {
  addEventListener(name, listener) {
    listeners[name] = listener;
    if (name === "PB_CONNECT") queueMicrotask(() => listener({ lastEventId: "client", data: "{}" }));
  }
  removeEventListener() {}
  close() {}
};
const sent = [];
function answer({ pathname }, method, body) {
  if (pathname === "/api/batch") return JSON.parse(body.get("@jsonPayload")).requests.map(({ body }, i) => ({ status: 200, body: { ...post, ...body, id: "b" + i } }));
  if (pathname === "/api/files/token") return { token: "file-token" };
  if (pathname.endsWith("/auth-with-password")) return { token, record: { id: "u1", name: "Ann" } };
  if (pathname === "/api/collections/posts") return { id: post.collectionId, name: "posts", type: "base", system: false, fields: [], listRule: "", viewRule: null, createRule: null, updateRule: null, deleteRule: null };
  if (method === "GET" && pathname.endsWith("/records")) return { page: 1, perPage: 1000, totalItems: 1, totalPages: 1, items: [post] };
  return post;
}
globalThis.fetch = async (input, { method, body }) => {
  const url = new URL(input);
  sent.push({ method, path: url.pathname, query: url.searchParams });
  return new Response(JSON.stringify(answer(url, method, body)), { status: 200 });
};
const pb = new PocketBase("http://pb.test", new BaseAuthStore());
pb.autoCancellation(false);
const last = () => sent.at(-1);

assert.equal((await sdk.latestPosts(pb, "x", 1)).page1.items[0].title, "T");
assert.equal((await sdk.postsCommentedWith(pb, "hi")).length, 1);
assert.equal((await sdk.renamePost(pb, "p1", "T")).title, "T");
assert.deepEqual(await sdk.createPostWithFiles(pb, "T", new File(["a"], "c.png"), [new Blob(["b"])]), { storedCover: "c.png", storedAttachments: ["a.txt"] });
assert.equal((await sdk.replacePostFiles(pb, "p1", new Blob(["a"]), "a.txt", new File(["b"], "b.txt"))).id, "p1");
assert.deepEqual(await sdk.createAndRead(pb, "T"), { id: "p1", author: undefined });
assert.equal(last().query.get("fields"), "id,title,expand.author");
assert.deepEqual(await sdk.postCards(pb), { lons: [1], titles: ["T"] });
assert.equal(last().query.get("sort"), "@random");
assert.equal((await sdk.postsNamedLikeTeams(pb)).length, 1);
assert.equal(last().query.get("filter"), "@collection.teams.title ?= title");
assert.equal(await sdk.signIn(pb, "a@example.test", "password"), "Ann");
assert.equal(pb.authStore.token, token);
assert.deepEqual(await sdk.publishWithComment(pb, "p1", "hi"), { title: "T", comment: "b1" });
const before = sent.length;
assert.deepEqual(await sdk.importPosts(pb, ["a", "b", "c"]), ["b0", "b1", "b2"]);
assert.equal(sent.length, before + 1);
assert.equal(await sdk.coverUrl(pb, post), "http://pb.test/api/files/pbc_1125843985/p1/c.png?thumb=100x100&token=file-token");
const shown = [];
const stop = await sdk.watchLivePosts(pb, (title) => shown.push(title));
const [topic] = Object.keys(listeners).filter((name) => name.startsWith("posts/*"));
listeners[topic]({ data: JSON.stringify({ action: "create", record: { title: "live" } }) });
assert.deepEqual(shown, ["live"]);
await stop();
assert.equal(await sdk.postsArePublic(pb), true);
assert.equal((await sdk.findAnywhere(pb, "notes", "label", "x")).length, 1);
assert.equal(last().path, "/api/collections/notes/records");
`;

/** Calls the functions of examples/pb-query/src/hooks.ts on an app double; tests/integration runs the same entries inside PocketBase. */
const HOOK_EXAMPLES_RUN = `
import { strict as assert } from "node:assert";
import * as hooks from "./build/src/hooks.js";

const calls = [];
const note = (name, result) => (...args) => {
  calls.push(name);
  return typeof result === "function" ? result(...args) : result;
};
class FakeRecord {
  constructor(collection, data = {}) {
    Object.assign(this, { owner: collection, data: { ...data }, fresh: data.id === undefined });
  }
  get id() { return this.data.id ?? "new"; }
  collection() { return this.owner; }
  isNew() { return this.fresh; }
  get(name) { return this.data[name]; }
  set(name, value) { this.data[name] = value; }
  getString(name) { return String(this.data[name] ?? ""); }
  ignoreUnchangedFields() { calls.push("ignoreUnchangedFields"); }
  postScan() {}
  refreshTokenKey() { this.data.tokenKey = "new"; }
}
const collectionOf = (name) => ({ id: name, name, type: name === "users" ? "auth" : "base", listRule: null, viewRule: name === "posts" ? "" : null, createRule: null, updateRule: null, deleteRule: null });
const post = new FakeRecord(collectionOf("posts"), { id: "p1", title: "T", status: "review" });
const user = new FakeRecord(collectionOf("users"), { id: "u1", tokenKey: "old" });
const statements = [];
const query = { bind: () => query, all: () => {}, execute: () => {} };
const app = {
  db: () => ({ newQuery: (sql) => (statements.push(sql), query) }),
  isTransactional: () => false,
  runInTransaction: (run) => run(app),
  findCachedCollectionByNameOrId: collectionOf,
  findRecordById: note("findRecordById", () => post),
  findRecordsByIds: note("findRecordsByIds", () => [post]),
  findRecordsByFilter: note("findRecordsByFilter", (name, filter, sort, limit) => (limit === 5 ? [post] : [])),
  findFirstRecordByData: note("findFirstRecordByData", (name, key, title) => new FakeRecord(collectionOf(name), { id: "t1", title })),
  findAuthRecordByEmail: note("findAuthRecordByEmail", () => user),
  countRecords: note("countRecords", 3),
  expandRecord: note("expandRecord", () => ({ author: { error: () => "no author" } })),
  canAccessRecord: note("canAccessRecord", (record, info, rule) => rule !== ""),
  deleteAllMFAsByRecord: note("deleteAllMFAsByRecord"),
  validate: note("validate"),
  save: note("save"),
  delete: note("delete", (record) => assert.equal(record, user)),
};
Object.assign(globalThis, {
  Record: FakeRecord,
  DynamicModel: class {},
  arrayOf: () => [],
  nullString: () => null,
  nullInt: () => null,
  nullFloat: () => null,
  nullBool: () => null,
  $dbx: { exp: (sql, params) => ({ sql, params }) },
});
const during = (run) => {
  calls.length = 0;
  return [run(), [...calls]];
};

assert.deepEqual(hooks.run(app, 1), { rows: [], perAuthor: [], loud: [], newest: null });
hooks.addTeams(app, ["a", "b"]);
assert.match(statements.at(-1), /^INSERT INTO/);
assert.equal(hooks.postsArePublic(app), true);
assert.deepEqual(during(() => hooks.publish(app, "p1")), [true, ["findRecordById", "save"]]);
assert.deepEqual([post.data.status, post.data["tags+"]], ["live", "news"]);
assert.equal(hooks.publish(app, "p1"), false);
assert.deepEqual(hooks.finders(app, "a"), { total: 3, team: "t1", titles: ["T"] });
assert.deepEqual(during(() => hooks.createTeam(app, "a")), ["new", ["validate", "save"]]);
assert.deepEqual(during(() => hooks.removeUser(app, "a@example.test"))[1], ["findAuthRecordByEmail", "deleteAllMFAsByRecord", "delete"]);
assert.equal(hooks.expandPost(app, post), "no author");
assert.equal(hooks.maySee(app, post, { context: "default", method: "GET", hasSuperuserAuth: () => false }), true);
hooks.signOutEverywhere(app, "a@example.test");
assert.equal(user.data.tokenKey, "new");
`;

function checkPbQuery(dir) {
  assert.ok(existsSync(join(dir, "node_modules/pb-query")), "pb-query is installed");
  rmSync(join(dir, "src"), { recursive: true, force: true });
  rmSync(join(dir, "generated"), { recursive: true, force: true });
  rmSync(join(dir, "build"), { recursive: true, force: true });
  cpSync(join(examples, "pb-query"), dir, { recursive: true });
  cpSync(schemaFixture, join(dir, "pb_schema.json"));

  // CLI bin: generate, then check passes on the fresh output and fails without writing on stale output.
  run(bin(dir, "pb-query"), ["generate", "--schema", "pb_schema.json", "--out", "generated/schema.ts"], dir);
  run(bin(dir, "pb-query"), ["check", "--schema", "pb_schema.json", "--out", "generated/schema.ts"], dir);
  writeFileSync(join(dir, "stale.ts"), "// stale\n");
  const stale = run(bin(dir, "pb-query"), ["check", "--schema", "pb_schema.json", "--out", "stale.ts"], dir, { allowFailure: true });
  assert.equal(stale.status, 1, "pb-query check exits 1 on stale output");
  assert.equal(readFileSync(join(dir, "stale.ts"), "utf8"), "// stale\n", "pb-query check writes nothing");
  // normalize: the fixture is stored as a normalized export, so normalizing it again is byte-identical.
  run(bin(dir, "pb-query"), ["normalize", "--schema", "pb_schema.json", "--out", "normalized.json"], dir);
  assert.equal(readFileSync(join(dir, "normalized.json"), "utf8"), readFileSync(join(dir, "pb_schema.json"), "utf8"), "pb-query normalize is byte-identical");

  // Types: the examples and the generated module typecheck against the published declarations, then run.
  // The JSVM and common program has no DOM or Node globals, so no SDK declaration, @types/node or lib.dom may reach it.
  const jsvmFiles = run(bin(dir, "tsc"), ["-p", "tsconfig.json", "--listFiles"], dir).stdout.split("\n").map((line) => line.trim().replaceAll("\\", "/"));
  assert.ok(jsvmFiles.some((file) => file.endsWith("node_modules/pb-query/dist/jsvm.d.ts")), "JSVM and common program loads pb-query/jsvm");
  for (const file of jsvmFiles) {
    assert.ok(
      !file.includes("node_modules/pb-query/dist/adapters/sdk/") && !file.includes("node_modules/@types/node/") && !/\/lib\.dom[.\w]*\.d\.ts$/.test(file),
      `JSVM and common program loads ${file}`,
    );
  }
  // SDK consumers bring Blob and File from the DOM lib (browser) or @types/node (Node).
  run(bin(dir, "tsc"), ["-p", "tsconfig.browser.json"], dir);
  run(bin(dir, "tsc"), ["-p", "tsconfig.node.json"], dir);
  for (const declaration of ["dist/sdk.d.ts", "dist/adapters/sdk/records.d.ts"]) {
    const text = readFileSync(join(dir, "node_modules/pb-query", declaration), "utf8");
    assert.ok(!/^\/\/\/\s*<reference/m.test(text), `${declaration} carries a reference directive`);
  }
  const manifest = JSON.parse(readFileSync(join(dir, "node_modules/pb-query/package.json"), "utf8"));
  assert.deepEqual(manifest.dependencies ?? {}, {}, "pb-query has no runtime dependencies");
  assert.deepEqual(Object.keys(manifest.exports), PB_QUERY_EXPORTS, "pb-query exports map");
  // sdk.ts is built apart from the JSVM and common program, which may not load the SDK.
  run(bin(dir, "tsc"), ["-p", "tsconfig.node.json", "--noEmit", "false"], dir);
  run("node", [join(dir, "build/src/main.js")], dir);
  for (const [file, program] of [["sdk-run.mjs", SDK_EXAMPLES_RUN], ["hooks-run.mjs", HOOK_EXAMPLES_RUN]]) {
    writeFileSync(join(dir, file), program);
    run("node", [file], dir);
  }
  for (const entry of ["pb-query", "pb-query/filter", "pb-query/sql", "pb-query/sdk", "pb-query/jsvm", "pb-query/codegen"]) {
    run("node", ["--input-type=module", "-e", `const m = await import(${JSON.stringify(entry)}); if (Object.keys(m).length === 0) process.exit(1);`], dir);
  }
  const sqlBuilders = ["collate", "glob", "notGlob", "match", "unaryPlus"];
  const builderTypes = run(
    "node",
    ["--input-type=module", "-e", `const m = await import("pb-query/sql"); process.stdout.write(JSON.stringify(${JSON.stringify(sqlBuilders)}.map((name) => typeof m[name])));`],
    dir,
  ).stdout;
  assert.deepEqual(JSON.parse(builderTypes), sqlBuilders.map(() => "function"), "pb-query/sql exports the SQLite syntax builders");
  const preparedTypes = run(
    "node",
    [
      "--input-type=module",
      "-e",
      'const sql = await import("pb-query/sql"); const jsvm = await import("pb-query/jsvm"); process.stdout.write(JSON.stringify([typeof sql.param, typeof sql.param?.text, typeof jsvm.prepareDbxExp]));',
    ],
    dir,
  ).stdout;
  assert.deepEqual(JSON.parse(preparedTypes), ["object", "function", "function"], "pb-query exports param and prepareDbxExp");

  // The built declarations export the SQLite syntax node and collation types.
  writeFileSync(
    join(dir, "sql-types.ts"),
    [
      'import { collate, unaryPlus, type Collation, type CollateNode, type UnaryPlusNode } from "pb-query/sql";',
      'import { f, table } from "pb-query";',
      'const T = table("t", { name: f.text() });',
      'export const collation: Collation = "NOCASE";',
      'export const collated: CollateNode = collate(T.name, collation).node as CollateNode;',
      'export const plus: UnaryPlusNode = unaryPlus(T.name).node as UnaryPlusNode;',
      'import { match, param, type Param } from "pb-query/sql";',
      'import { prepareDbxExp, type JsvmDbx, type PreparedDbxExp } from "pb-query/jsvm";',
      'const F = table("t_fts", { name: f.text() });',
      'export const query: Param<"query", string, "pbq.slot query text"> = param.text("query");',
      'export const plan: PreparedDbxExp<{ query: string }> = prepareDbxExp([T, F], match(F, query), "s");',
      'export const bound = (dbx: JsvmDbx): unknown => plan.bind(dbx, { query: "q" });',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "tsconfig.sql-types.json"),
    `${JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { noEmit: true }, include: ["sql-types.ts"], exclude: [] }, null, 2)}\n`,
  );
  run(bin(dir, "tsc"), ["-p", "tsconfig.sql-types.json"], dir);

  // The JSVM bundle pulls in no codegen, CLI, Node built-in or ESLint code.
  run(
    bin(dir, "esbuild"),
    ["src/hooks.ts", "--bundle", "--format=cjs", "--target=es2015", "--platform=neutral", "--metafile=meta.json", "--outfile=out/hooks.js", "--log-level=warning"],
    dir,
  );
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const inputs = Object.keys(meta.inputs);
  assert.ok(inputs.includes("node_modules/pb-query/dist/jsvm.js"), `bundle uses the published pb-query/jsvm: ${inputs.join(", ")}`);
  for (const input of inputs) {
    assert.ok(!/(^|\/)(codegen|cli)(\.js$|\/)|eslint|^node:/.test(input), `JSVM bundle contains ${input}`);
    for (const imported of meta.inputs[input].imports) assert.ok(!imported.path.startsWith("node:"), `JSVM bundle imports ${imported.path}`);
  }
}

/** A schema whose rules, secrets and unknown options hold marker strings leaves none in its module or a browser bundle of it. */
function checkNoServerOptions(dir) {
  const marker = "PBQ_SERVER_ONLY";
  const ruleKeys = ["listRule", "viewRule", "createRule", "updateRule", "deleteRule", "authRule", "manageRule", "viewQuery", "futureOption"];
  const schema = JSON.parse(readFileSync(schemaFixture, "utf8")).map((collection) => ({
    ...collection,
    ...Object.fromEntries(ruleKeys.map((key) => [key, `${marker} ${key}`])),
    ...Object.fromEntries(["authToken", "passwordResetToken", "emailChangeToken", "verificationToken", "fileToken"].map((key) => [key, { secret: marker, duration: 987654321 }])),
    ...Object.fromEntries(["verificationTemplate", "resetPasswordTemplate", "confirmEmailChangeTemplate"].map((key) => [key, { subject: marker, body: marker }])),
    oauth2: { enabled: true, providers: [{ name: "google", clientId: marker, clientSecret: marker }] },
    mfa: { enabled: true, duration: 987654321, rule: marker },
    fields: collection.fields.map((field) => ({ ...field, help: marker, futureOption: marker })),
  }));
  mkdirSync(join(dir, "marked"));
  writeFileSync(join(dir, "marked/pb_schema.json"), JSON.stringify(schema));
  run(bin(dir, "pb-query"), ["generate", "--schema", "marked/pb_schema.json", "--out", "marked/schema.ts"], dir);
  writeFileSync(join(dir, "marked/browser.ts"), 'import { collectionIdOf } from "pb-query";\nimport * as schema from "./schema.js";\nconsole.log(collectionIdOf(schema.POSTS), schema);\n');
  run(bin(dir, "esbuild"), ["marked/browser.ts", "--bundle", "--format=esm", "--platform=browser", "--outfile=marked/browser.js", "--log-level=warning"], dir);
  for (const file of ["marked/schema.ts", "marked/browser.js"]) {
    const text = readFileSync(join(dir, file), "utf8");
    assert.ok(text.includes(schema.find(({ name }) => name === "posts").id), `${file} keeps the collection ID`);
    for (const secret of [marker, "987654321", ...ruleKeys]) assert.ok(!text.includes(secret), `${file} contains ${secret}`);
  }
}

/** Compiles the consumer fixtures against the published declarations under each option set; sdk-auth.ts needs the SDK (checkSdkAuth). */
function checkConsumerTypes(dir) {
  assert.equal(TYPESCRIPT, "typescript@6.0.3", "consumer fixtures compile with the consumers' TypeScript");
  cpSync(consumerFixtures, join(dir, "consumer"), { recursive: true });
  for (const options of CONSUMER_OPTIONS) {
    const config = `tsconfig.consumer-${optionsName(options)}.json`;
    const compilerOptions = { target: "ES2022", lib: ["ES2022"], strict: true, skipLibCheck: false, types: [], noEmit: true, ...options };
    writeFileSync(join(dir, config), `${JSON.stringify({ compilerOptions, include: ["consumer"], exclude: ["consumer/sdk-auth.ts"] }, null, 2)}\n`);
    run(bin(dir, "tsc"), ["-p", config], dir);
  }
}

/**
 * The type tests and every fixture they import, by their path below packages/pb-query/tests. Throws with the name of the test for
 * an import that is no fixture, no published entry and no installed package.
 */
function typeTestFiles(tests, directory) {
  const entries = PB_QUERY_EXPORTS.map((entry) => join(directory, "../src", entry === "." ? "index" : entry));
  const files = new Set();
  const add = (file, test) => {
    if (files.has(file)) return;
    files.add(file);
    for (const { fileName } of ts.preProcessFile(readFileSync(file, "utf8")).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const target = resolve(dirname(file), fileName).replace(/\.js$/, "");
      if (entries.includes(target)) continue;
      assert.ok(dirname(target) === directory && existsSync(`${target}.ts`), `${basename(test)} needs ${fileName}, which pb-query does not export`);
      add(`${target}.ts`, test);
    }
  };
  for (const test of tests) add(join(directory, test), test);
  return [...files];
}

/**
 * Compiles every pb-query type test with an [api:] tag, unchanged, against the installed declarations under each option set. The
 * tests import ../src/<entry>.js, so src/ here holds one file per export of the package, which exports that entry again.
 */
function checkTaggedTypeTests(dir) {
  const tagged = [...new Set(scanTests(root).filter(({ kind, ids }) => kind === "type" && ids.length > 0).map(({ file }) => basename(file)))];
  assert.ok(tagged.length > 0, "no type test carries an [api:] tag");
  const prepare = (project) => {
    mkdirSync(join(project, "tests"), { recursive: true });
    mkdirSync(join(project, "src"));
    for (const file of typeTestFiles(tagged, typeTests)) cpSync(file, join(project, "tests", basename(file)));
    for (const entry of PB_QUERY_EXPORTS) {
      writeFileSync(join(project, "src", entry === "." ? "index.ts" : `${entry}.ts`), `export * from ${JSON.stringify(join("pb-query", entry))};\n`);
    }
  };
  const compile = (project, options) => {
    const config = `tsconfig.${optionsName(options)}.json`;
    // vitest's own declarations need skipLibCheck; checkConsumerTypes checks those of pb-query without it.
    const compilerOptions = { target: "ES2022", lib: ["ES2022"], strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true, types: ["node"], noEmit: true, ...options };
    writeFileSync(join(project, config), `${JSON.stringify({ compilerOptions, include: ["tests", "src"] }, null, 2)}\n`);
    return run(bin(dir, "tsc"), ["-p", config, "--pretty", "false"], project, { allowFailure: true });
  };

  const project = join(dir, "tagged");
  prepare(project);
  for (const options of CONSUMER_OPTIONS) {
    const { status, stdout } = compile(project, options);
    assert.equal(status, 0, `the tagged type tests fail against the published declarations (${optionsName(options)}):\n${stdout}`);
  }

  // The check notices a looser declaration: the negative cases of collectionIdOf() stop failing in a copy of the package.
  const loosened = join(dir, "loosened");
  prepare(loosened);
  const copy = join(loosened, "node_modules/pb-query");
  cpSync(join(dir, "node_modules/pb-query"), copy, { recursive: true });
  const declaration = join(copy, "dist/dsl/names.d.ts");
  const text = readFileSync(declaration, "utf8");
  const loose = text.replace(/collectionIdOf\([^)]*\)/, "collectionIdOf(collection: any)");
  assert.notEqual(loose, text, "dist/dsl/names.d.ts declares collectionIdOf()");
  writeFileSync(declaration, loose);
  const { status, stdout } = compile(loosened, CONSUMER_OPTIONS[0]);
  assert.notEqual(status, 0, "the tagged type tests pass with a loosened declaration");
  assert.match(stdout, /collection-id-types\.test\.ts\(\d+,\d+\): error TS2578/, "the loosened declaration fails its negative cases");

  // A tagged test of a module that is not exported is named, not skipped.
  const unexported = join(dir, "unexported/tests");
  mkdirSync(unexported, { recursive: true });
  writeFileSync(join(unexported, "internal-types.test.ts"), 'import { fieldNode } from "../src/ast/nodes.js";\n');
  assert.throws(() => typeTestFiles(["internal-types.test.ts"], unexported), /internal-types\.test\.ts needs \.\.\/src\/ast\/nodes\.js/);
}

/** Runs in the project of checkSdkAuth: the REQ-004 calls through createAuth and on the SDK itself, without a server. */
const SDK_AUTH_RUN = `
import { strict as assert } from "node:assert";
import PocketBase, { BaseAuthStore } from "pocketbase";
import { createAuth } from "pb-query/sdk";
import { refresh, refreshWide, signIn } from "./build/sdk-auth.js";

const token = "e30." + Buffer.from(JSON.stringify({ type: "auth", exp: 4102444800 })).toString("base64url") + ".sig";
const provider = { name: "google", displayName: "Google", state: "s", authURL: "https://accounts.test/?redirect_uri=", codeVerifier: "v", codeChallenge: "c", codeChallengeMethod: "S256" };
let deliver;
globalThis.EventSource = class {
  addEventListener(name, listener) {
    if (name === "PB_CONNECT") queueMicrotask(() => listener({ lastEventId: "client", data: "{}" }));
    if (name === "@oauth2") deliver = (data) => listener({ lastEventId: "client", data: JSON.stringify(data) });
  }
  removeEventListener() {}
  close() {}
};
async function run(steps, status = 200) {
  const sent = [];
  globalThis.fetch = async (url, { method, headers, body }) => {
    sent.push({ url, method, headers, body });
    const answer = url.includes("/auth-methods") ? { oauth2: { providers: [provider] } } : { token, record: { id: "u", name: "Ann" }, meta: { isNew: true } };
    return new Response(JSON.stringify(status === 200 ? answer : { status, message: "no", data: {} }), { status });
  };
  const pb = new PocketBase("http://pb.test", new BaseAuthStore());
  pb.authStore.save("old", null);
  const result = await steps(pb).catch(({ status, isAbort, response }) => ({ status, isAbort, response }));
  return { sent, result, token: pb.authStore.token, record: pb.authStore.record };
}
const config = { provider: "google", scopes: ["email"], createData: { name: "Ann" }, urlCallback: () => deliver({ state: "client", code: "code" }) };
const native = await run((pb) => pb.collection("users").authWithOAuth2(config).then(({ record, meta }) => ({ name: record.name, isNew: meta.isNew })));
const signedIn = await run((pb) => signIn(pb, "google", config.urlCallback));
assert.deepEqual(signedIn, native);
assert.deepEqual(signedIn.result, { name: "Ann", isNew: true });
assert.equal(signedIn.token, token);
for (const status of [200, 401, 500]) {
  const refreshed = await run((pb) => refresh(pb, { expand: "group" }), status);
  assert.deepEqual(refreshed, await run((pb) => pb.collection("users").authRefresh({ expand: "group" }).then(({ record }) => record), status));
  assert.equal(refreshed.sent.length, 1);
  // What a 401 leaves in the store differs between SDK versions; the comparison above covers it.
  if (status !== 401) assert.equal(refreshed.token, status === 200 ? token : "old");
}
const wide = await run((pb) => refreshWide(pb, { fields: "token", expand: "group" }));
assert.equal(wide.result, "ANN");
assert.deepEqual(new URL(wide.sent[0].url).searchParams.getAll("fields"), []);
assert.deepEqual(new URL(wide.sent[0].url).searchParams.getAll("expand"), ["group"]);
assert.throws(() => createAuth(new PocketBase("http://pb.test")).authRefresh("users"), { name: "PbQueryError" });
`;

/** Compiles sdk-auth.ts against an installed SDK under each option set, then runs its calls next to the SDK's own. */
function checkSdkAuth(dir) {
  cpSync(join(consumerFixtures, "sdk-auth.ts"), join(dir, "sdk-auth.ts"));
  const compile = (name, options) => {
    const compilerOptions = { target: "ES2022", lib: ["ES2022", "DOM", "DOM.Iterable"], strict: true, skipLibCheck: false, types: [], noEmit: true, ...options };
    writeFileSync(join(dir, name), `${JSON.stringify({ compilerOptions, files: ["sdk-auth.ts"] }, null, 2)}\n`);
    run(bin(dir, "tsc"), ["-p", name], dir);
  };
  for (const options of CONSUMER_OPTIONS) compile(`tsconfig.${optionsName(options)}.json`, options);
  compile("tsconfig.build.json", { module: "NodeNext", moduleResolution: "NodeNext", noEmit: false, outDir: "build" });
  writeFileSync(join(dir, "run.mjs"), SDK_AUTH_RUN);
  run("node", ["run.mjs"], dir);
}

function checkPbEslint(dir) {
  assert.ok(existsSync(join(dir, "node_modules/pb-eslint")), "pb-eslint is installed");
  cpSync(join(examples, "pb-eslint/eslint.config.example.mjs"), join(dir, "eslint.config.mjs"));
  cpSync(join(examples, "pb-eslint/pb_hooks"), join(dir, "pb_hooks"), { recursive: true });
  writeFileSync(
    join(dir, "lint.mjs"),
    [
      'import { ESLint } from "eslint";',
      // Inline directives in the sample target the repository's own lint setup, not this project.
      "const eslint = new ESLint({ allowInlineConfig: false });",
      'const [result] = await eslint.lintFiles(["pb_hooks/sample.pb.js"]);',
      "process.stdout.write(JSON.stringify(result.messages.map((m) => `${m.ruleId}:${m.messageId}`).sort()));",
      "",
    ].join("\n"),
  );
  const hits = JSON.parse(run("node", ["lint.mjs"], dir).stdout);
  assert.deepEqual(hits, EXPECTED_ESLINT_HITS, "pb-eslint reports the expected rule hits");
}

const work = mkdtempSync(join(tmpdir(), "pb-query-package-"));
try {
  const tarballs = join(work, "tarballs");
  mkdirSync(tarballs);
  const pbQuery = pack(join(root, "packages/pb-query"), tarballs);
  const pbEslint = pack(join(root, "packages/pb-eslint"), tarballs);
  for (const file of ["dist/index.d.ts", "dist/filter.js", "dist/sql.js", "dist/sdk.js", "dist/jsvm.js", "dist/codegen.js", "dist/cli.js"]) {
    assert.ok(pbQuery.files.includes(file), `pb-query tarball lacks ${file}`);
  }
  assert.ok(pbEslint.files.includes("dist/index.js") && pbEslint.files.includes("dist/index.d.ts"), "pb-eslint tarball lacks dist");
  assert.ok(pbEslint.files.some((file) => file.startsWith("docs/rules/")), "pb-eslint tarball lacks rule docs");

  const queryOnly = newProject(work, "query-only", [pbQuery.tarball, TYPESCRIPT, ESBUILD, TYPES_NODE, SDK]);
  assert.ok(!existsSync(join(queryOnly, "node_modules/pb-eslint")) && !existsSync(join(queryOnly, "node_modules/eslint")), "pb-query pulls in no lint code");
  checkPbQuery(queryOnly);
  checkConsumerTypes(queryOnly);
  checkNoServerOptions(queryOnly);

  for (const version of SDK_VERSIONS) checkSdkAuth(newProject(work, `sdk-${version}`, [pbQuery.tarball, TYPESCRIPT, `pocketbase@${version}`]));

  checkTaggedTypeTests(newProject(work, "type-tests", [pbQuery.tarball, TYPESCRIPT, TYPES_NODE, SDK, VITEST]));

  const eslintOnly = newProject(work, "eslint-only", [pbEslint.tarball, ESLINT]);
  assert.ok(!existsSync(join(eslintOnly, "node_modules/pb-query")), "pb-eslint pulls in no pb-query");
  checkPbEslint(eslintOnly);

  const both = newProject(work, "both", [pbQuery.tarball, pbEslint.tarball, ...TOOLS, TYPES_NODE, SDK]);
  checkPbQuery(both);
  checkPbEslint(both);
  npm(["uninstall", "pb-query"], both);
  assert.ok(!existsSync(join(both, "node_modules/pb-query")), "pb-query is uninstalled");
  checkPbEslint(both);
  npm(["install", pbQuery.tarball], both);
  npm(["uninstall", "pb-eslint"], both);
  assert.ok(!existsSync(join(both, "node_modules/pb-eslint")), "pb-eslint is uninstalled");
  checkPbQuery(both);
} finally {
  rmSync(work, { recursive: true, force: true });
}
