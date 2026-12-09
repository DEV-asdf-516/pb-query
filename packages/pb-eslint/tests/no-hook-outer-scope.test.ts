import rule from "../src/rules/no-hook-outer-scope.js";
import { asRule, jsvmTester, plainTester } from "./rule-tester.js";

jsvmTester.run("no-hook-outer-scope", asRule(rule), {
  valid: [
    'routerAdd("GET", "/x", (e) => { const lib = require(`${__hooks}/lib.js`); return e.json(200, lib.run($app)); });',
    'onRecordCreate((e) => { const limit = 10; e.next(); return limit; }, "posts");',
    'cronAdd("job", "* * * * *", () => { $app.logger().info("tick"); });',
    // Not a PocketBase registration: a local function with the same name, or an unrelated router.
    "function routerAdd(cb) { return cb; } const limit = 1; routerAdd(() => limit);",
    "const limit = 1; router.add((e) => limit);",
    "const limit = 1; app.onRecordCreate(() => limit);",
  ],
  invalid: [
    {
      code: 'const limit = 10; routerAdd("GET", "/x", (e) => e.json(200, { limit, again: limit }));',
      errors: [{ messageId: "outerReference", data: { name: "limit" } }],
    },
    {
      code: 'import helper from "./helper.js"; onRecordCreate((e) => { helper(e); e.next(); }, "posts");',
      errors: [{ messageId: "outerReference", data: { name: "helper" } }],
    },
    {
      code: 'function util() {} cronAdd("job", "* * * * *", function () { util(); });',
      errors: [{ messageId: "outerReference", data: { name: "util" } }],
    },
    {
      code: 'const header = "x"; routerAdd("GET", "/x", (e) => e.next(), (e) => { e.response.header().set(header, "1"); return e.next(); });',
      errors: [{ messageId: "outerReference", data: { name: "header" } }],
    },
  ],
});

plainTester.run("no-hook-outer-scope (implicit globals)", asRule(rule), {
  valid: ['routerAdd("GET", "/x", (e) => e.json(200, { ok: typeof $app }));'],
  invalid: [
    {
      code: 'const shared = {}; onBootstrap((e) => { shared.ready = true; e.next(); });',
      errors: [{ messageId: "outerReference", data: { name: "shared" } }],
    },
  ],
});
