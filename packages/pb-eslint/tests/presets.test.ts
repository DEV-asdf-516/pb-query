import { ESLint, type Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.js";

const lint = async (configs: Linter.Config[], code: string, filePath: string) => {
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: configs });
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages.map((m) => m.ruleId ?? m.message) ?? [];
};

const presets = (sourceType?: "script" | "module"): Linter.Config[] => {
  const options = sourceType === undefined ? undefined : { sourceType };
  return [
    ...(plugin.configs.strict as Linter.Config[]),
    ...(plugin.configs.jsvm(["pb_hooks/**/*.js", "pb_migrations/**/*.js"], options) as Linter.Config[]),
    ...(plugin.configs.migrations(["pb_migrations/**/*.js"], options) as Linter.Config[]),
  ];
};

const migrationBody = `migrate((app) => {
  const posts = app.findCollectionByNameOrId("posts");
  app.save(posts);
  app.db().select("id").from("posts").limit(1).all(rows);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("posts"));
});
`;

describe("strict + jsvm + migrations", () => {
  it("reports only migration-isolation for a schema require in a script migration with string names", async () => {
    const code = `const schema = require(\`\${__hooks}/schema.js\`);\nconsole.log(schema);\n${migrationBody}`;
    expect(await lint(presets(), code, "pb_migrations/1_init.js")).toEqual(["pb/migration-isolation"]);
  });

  it("reports only migration-isolation for a schema value import in a module migration with string names", async () => {
    const code = `import { POSTS } from "../src/schema.js";\nconsole.log(POSTS);\n${migrationBody}`;
    expect(await lint(presets("module"), code, "pb_migrations/1_init.js")).toEqual(["pb/migration-isolation"]);
  });

  it("still reports prefer-typed-fields for a string name in a runtime hook", async () => {
    const code = 'routerAdd("GET", "/x", (e) => e.json(200, e.app.findRecordById("posts", e.request.pathValue("id"))));\n';
    expect(await lint(presets(), code, "pb_hooks/main.pb.js")).toEqual(["pb/prefer-typed-fields"]);
  });
});
