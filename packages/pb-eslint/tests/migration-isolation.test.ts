import rule from "../src/rules/migration-isolation.js";
import { asRule, jsvmTester, typedFile, typedTester } from "./rule-tester.js";

jsvmTester.run("migration-isolation", asRule(rule), {
  valid: [
    'migrate((app) => { const c = new Collection({ name: "notes", type: "base" }); app.save(c); });',
    { code: 'const lib = require("./shared.js"); migrate((app) => lib.up(app));', options: [{ allow: ["./shared.js"] }] },
    { code: 'import { up } from "./shared.js"; migrate(up);', options: [{ allow: ["./shared.js"] }] },
    // A locally declared require is not the module loader.
    'function require(name) { return name; } require("./x.js");',
  ],
  invalid: [
    { code: 'import { up } from "./shared.js"; migrate(up);', errors: [{ messageId: "isolatedImport", data: { source: "./shared.js" } }] },
    { code: 'migrate((app) => { const lib = require(`${__hooks}/lib.js`); lib.up(app); });', errors: [{ messageId: "isolatedImport" }] },
    { code: 'export * from "./helpers.js";', errors: [{ messageId: "isolatedImport" }] },
    { code: 'export { up } from "./helpers.js";', errors: [{ messageId: "isolatedImport" }] },
    { code: 'migrate(async () => { await import("./later.js"); });', errors: [{ messageId: "isolatedImport" }] },
    {
      code: 'const a = require("./a.js"); const b = require("./b.js");',
      options: [{ allow: ["./a.js"] }],
      errors: [{ messageId: "isolatedImport", data: { source: "./b.js" } }],
    },
  ],
});

typedTester.run("migration-isolation (TypeScript)", asRule(rule), {
  valid: [{ filename: typedFile, code: 'import type { Up } from "./types.js"; declare const up: Up; export { up };' }],
  invalid: [{ filename: typedFile, code: 'import { up } from "./types.js"; export { up };', errors: [{ messageId: "isolatedImport" }] }],
});
