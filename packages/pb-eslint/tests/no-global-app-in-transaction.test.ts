import rule from "../src/rules/no-global-app-in-transaction.js";
import { asRule, jsvmTester } from "./rule-tester.js";

jsvmTester.run("no-global-app-in-transaction", asRule(rule), {
  valid: [
    "$app.runInTransaction((txApp) => { txApp.save(record); });",
    'routerAdd("POST", "/x", (e) => { e.app.runInTransaction((tx) => { tx.save(record); }); return e.json(200, { id: e.request.pathValue("id") }); });',
    "other.runInTransaction(() => { $app.save(record); });",
    "function run($app) { $app.runInTransaction(() => { $app.save(record); }); }",
    "$app.runInTransaction((tx) => { const $app = tx; $app.save(record); });",
    // e.app reassigned to the transaction app as a direct statement: later e.app uses and e.next() run in the transaction.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; e.app.save(e.record); e.next(); }); });',
    'onRecordCreateRequest((e) => { e.app.runInTransaction(function (txApp) { e.next(); e.app = txApp; e.next(); }); });',
    // A conditional assignment of the same transaction app keeps the exemption.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; if (retry) { e.app = txApp; } e.app.save(a); }); });',
    // The reassigned app belongs to another event object.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; const other = {}; other.app = cached; e.app.save(a); }); });',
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
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app.save(a); e.app = txApp; e.next(); }); });',
      errors: [{ messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { if (ok) { e.app = txApp; } e.next(); e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { [1].forEach(() => { e.app = txApp; }); e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { const other = txApp; e.app = other; e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; e.app = $app; e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "globalApp" }, { messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; $app.save(a); e.next(); }); });',
      errors: [{ messageId: "globalApp" }],
    },
    {
      // A conditional reassignment to another app: later uses may run outside the transaction.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; if (x) { e.app = cached; } e.app.save(a); e.app.db().newQuery("DELETE FROM t").execute(); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // Only a direct e.app = txApp restores the exemption, and only after it.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; if (x) { e.app = cached; } else { e.app.save(a); } e.app = txApp; e.app.save(b); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // In a loop the reassignment reaches uses written above it.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; for (const r of rows) { e.app.save(r); e.app = cached; } }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // A nested function that reassigns it.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; e.app.save(a); const swap = () => { e.app = cached; }; swap(); e.app.save(b); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // A hoisted function declaration can run before its position.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; swap(); e.app.save(a); function swap() { e.app = cached; } }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // Compound assignment.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; e.app ||= cached; e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // Destructuring assignment.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; ({ app: e.app } = cached); e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      // A function that replaces e.app can run after e.app is restored.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { const swap = () => { e.app = cached; }; e.app = txApp; swap(); e.app.save(a); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
  ],
});
