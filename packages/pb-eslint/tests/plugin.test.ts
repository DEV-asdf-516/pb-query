import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, type Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.js";

const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
const docsDir = fileURLToPath(new URL("../docs/rules/", import.meta.url));

describe("pb-eslint plugin", () => {
  it("exposes meta, the rules and the configs", () => {
    expect(plugin.meta.name).toBe("pb-eslint");
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(plugin.meta.version).toBe(packageJson.version);
    const recommended = ["no-filter-in-sql", "no-global-app-in-transaction", "no-unsafe-query-interpolation"];
    const jsvmOnly = ["no-hook-outer-scope", "no-node-in-jsvm"];
    const optionFreeOptIn = [
      "no-query-in-loop",
      "no-unbounded-query",
      "no-unsafe-bulk-write",
      "prefer-query-builder",
      "prefer-typed-fields",
    ];
    expect(Object.keys(plugin.rules).sort()).toEqual([...recommended, ...jsvmOnly, ...optionFreeOptIn, "migration-isolation", "layer-boundaries"].sort());
    expect(Object.keys(plugin.configs.recommended[0]?.rules ?? {}).sort()).toEqual(recommended.map((name) => `pb/${name}`));
    expect(Object.keys(plugin.configs.strict[0]?.rules ?? {}).sort()).toEqual([...recommended, ...optionFreeOptIn].map((name) => `pb/${name}`).sort());
    const [jsvm] = plugin.configs.jsvm(["pb_hooks/**/*.js"]);
    expect(jsvm?.files).toEqual(["pb_hooks/**/*.js"]);
    expect(jsvm?.languageOptions?.globals).toMatchObject({
      $app: "readonly",
      routerAdd: "readonly",
      onRecordCreate: "readonly",
      onRecordAuthWithOAuth2Request: "readonly",
      __hooks: "readonly",
      require: "readonly",
      console: "readonly",
    });
    expect(jsvm?.languageOptions?.sourceType).toBe("script");
    expect(plugin.configs.jsvm(["pb_hooks/**/*.js"], { sourceType: "module" })[0]?.languageOptions?.sourceType).toBe("module");
    expect(Object.keys(jsvm?.rules ?? {}).sort()).toEqual(jsvmOnly.map((name) => `pb/${name}`));
    const [migrations] = plugin.configs.migrations(["pb_migrations/**/*.js"]);
    expect(migrations?.files).toEqual(["pb_migrations/**/*.js"]);
    expect(Object.keys(migrations?.rules ?? {})).toEqual(["pb/migration-isolation"]);
    expect(migrations?.languageOptions?.sourceType).toBe("script");
    expect(plugin.configs.migrations(["pb_migrations/**/*.js"], { sourceType: "module" })[0]?.languageOptions?.sourceType).toBe("module");
    for (const [name, rule] of Object.entries(plugin.rules)) {
      expect(rule.meta.docs?.url).toBe(`docs/rules/${name}.md`);
      expect(existsSync(join(docsDir, `${name}.md`))).toBe(true);
      expect(Array.isArray(rule.meta.schema)).toBe(true);
    }
  });

  it("strict reports opt-in hits but leaves save() in loops and SQL functions alone", async () => {
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [...(plugin.configs.strict as Linter.Config[]), ...(plugin.configs.jsvm(["**/*.pb.js"]) as Linter.Config[])],
    });
    const [result] = await eslint.lintText(
      'routerAdd("GET", "/x", (e) => {\n  for (const r of e.app.findRecordsByFilter(POSTS, "id != \'\'", "", 10, 0)) e.app.save(r);\n  e.app.db().select("lower(title)").from(POSTS).all(rows);\n});\n',
      { filePath: "pb_hooks/main.pb.js" },
    );
    expect(result?.messages.map((m) => m.ruleId)).toEqual(["pb/no-unbounded-query"]);
  });

  it("keeps JSVM and migration rules out of Node files under recommended and strict", async () => {
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [
        ...(plugin.configs.strict as Linter.Config[]),
        ...(plugin.configs.jsvm(["pb_hooks/**/*.js"]) as Linter.Config[]),
        ...(plugin.configs.migrations(["pb_migrations/**/*.js"], { sourceType: "module" }) as Linter.Config[]),
      ],
    });
    const node = 'import { readFileSync } from "node:fs";\nimport PocketBase from "pocketbase";\nconst pb = new PocketBase(process.env.PB_URL);\nexport const seed = () => pb.collection("p").create(JSON.parse(readFileSync("seed.json", "utf8")));\n';
    const [nodeResult] = await eslint.lintText(node, { filePath: "src/seed.js" });
    expect(nodeResult?.messages.map((m) => m.ruleId)).toEqual(["pb/prefer-typed-fields"]);
    const [migrationResult] = await eslint.lintText('import x from "./helpers.js";\nmigrate((app) => x(app));\n', { filePath: "pb_migrations/1_init.js" });
    expect(migrationResult?.messages.map((m) => m.ruleId)).toEqual(["pb/migration-isolation"]);
  });

  it("loads in ESLint flat config under the pb namespace with JSVM globals", async () => {
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [
        ...(plugin.configs.recommended as Linter.Config[]),
        ...(plugin.configs.jsvm(["**/*.pb.js"]) as Linter.Config[]),
      ],
    });
    const [result] = await eslint.lintText(
      'const fs = require("fs");\nconst limit = 5;\nrouterAdd("GET", "/x", (e) => e.json(200, $app.findRecordsByFilter("posts", `n = ${limit}`)));\n',
      { filePath: "pb_hooks/main.pb.js" },
    );
    expect(result?.messages.map((m) => m.ruleId).sort()).toEqual([
      "pb/no-hook-outer-scope",
      "pb/no-node-in-jsvm",
      "pb/no-unsafe-query-interpolation",
    ]);
  });

  it("imports neither pb-query nor the PocketBase SDK", () => {
    const files = readdirSync(srcDir, { recursive: true }).map(String).filter((file) => file.endsWith(".ts"));
    for (const file of files) {
      const source = readFileSync(join(srcDir, file), "utf8");
      expect(source).not.toMatch(/^\s*(import|export)[^;]*from\s+["'](pb-query|pocketbase)(\/[^"']*)?["']/m);
      expect(source).not.toMatch(/^[^/\n]*require\(["'](pb-query|pocketbase)["']\)/m);
    }
  });
});
