import rule from "../src/rules/no-global-app-in-transaction.js";
import { asRule, jsvmTester } from "./rule-tester.js";

jsvmTester.run("no-global-app-in-transaction", asRule(rule), {
  valid: [
    "$app.runInTransaction((txApp) => { txApp.save(record); });",
    'routerAdd("POST", "/x", (e) => { e.app.runInTransaction((tx) => { tx.save(record); }); return e.json(200, { id: e.request.pathValue("id") }); });',
    "other.runInTransaction(() => { $app.save(record); });",
    "function run($app) { $app.runInTransaction(() => { $app.save(record); }); }",
    "$app.runInTransaction((tx) => { const $app = tx; $app.save(record); });",
  ],
  invalid: [
    { code: "$app.runInTransaction((tx) => { $app.save(record); });", errors: [{ messageId: "globalApp" }] },
    {
      code: "migrate((app) => { app.runInTransaction((tx) => { tx.save(a); app.save(b); }); });",
      errors: [{ messageId: "outerApp" }],
    },
    {
      code: 'routerAdd("POST", "/x", (e) => { e.app.runInTransaction((tx) => { e.app.save(record); }); });',
      errors: [{ messageId: "outerApp" }],
    },
    {
      code: "const app = $app; app.runInTransaction(function (tx) { app.delete(record); $app.save(other); });",
      errors: [{ messageId: "outerApp" }, { messageId: "globalApp" }],
    },
  ],
});
