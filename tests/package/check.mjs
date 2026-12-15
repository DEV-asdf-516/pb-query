// Packs pb-query and pb-eslint, installs each tarball into fresh projects outside the workspace and exercises the
// published shape there (DEC-016). Exits non-zero on the first failing check.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const examples = join(root, "examples");
const schemaFixture = join(root, "packages/pb-query/tests/fixtures/pb_schema.json");
const toolVersion = (name) => JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version;
const TOOLS = ["typescript", "esbuild", "eslint"].map((name) => `${name}@${toolVersion(name)}`);
const [TYPESCRIPT, ESBUILD, ESLINT] = TOOLS;
const TYPES_NODE = `@types/node@${toolVersion("@types/node")}`;
const PB_QUERY_EXPORTS = [".", "./filter", "./sql", "./sdk", "./jsvm", "./codegen"];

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
  run("node", [join(dir, "build/src/main.js")], dir);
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

  const queryOnly = newProject(work, "query-only", [pbQuery.tarball, TYPESCRIPT, ESBUILD, TYPES_NODE]);
  assert.ok(!existsSync(join(queryOnly, "node_modules/pb-eslint")) && !existsSync(join(queryOnly, "node_modules/eslint")), "pb-query pulls in no lint code");
  checkPbQuery(queryOnly);

  const eslintOnly = newProject(work, "eslint-only", [pbEslint.tarball, ESLINT]);
  assert.ok(!existsSync(join(eslintOnly, "node_modules/pb-query")), "pb-eslint pulls in no pb-query");
  checkPbEslint(eslintOnly);

  const both = newProject(work, "both", [pbQuery.tarball, pbEslint.tarball, ...TOOLS, TYPES_NODE]);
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
