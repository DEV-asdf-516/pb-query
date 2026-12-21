import rule from "../src/rules/no-global-app-in-transaction.js";
import { readFileSync } from "node:fs";
import { Linter } from "eslint";
import { expect, it } from "vitest";
import { JSVM_GLOBALS } from "../src/configs/jsvm-globals.js";
import { asRule, fixturesDir, jsvmTester, scriptTester } from "./rule-tester.js";

jsvmTester.run("no-global-app-in-transaction", asRule(rule), {
  valid: [
    "$app.runInTransaction((txApp) => { txApp.save(record); });",
    'routerAdd("POST", "/x", (e) => { e.app.runInTransaction((tx) => { tx.save(record); }); return e.json(200, { id: e.request.pathValue("id") }); });',
    "other.runInTransaction(() => { $app.save(record); });",
    "function run($app) { $app.runInTransaction(() => { $app.save(record); }); }",
    "$app.runInTransaction((tx) => { const $app = tx; $app.save(record); });",
    // e.app reassigned to the transaction app as a direct statement: later e.app uses and e.next() run in the transaction.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; e.app.save(e.record); e.next(); }); });',
    // A hoisted function called only after the transaction app is in place.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; write(); e.next(); function write() { e.app.save(r); } }); });',
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e["app"] = txApp; e["app"].save(r); e.next(); }); });',
    'onRecordCreateRequest((e) => { e.app.runInTransaction(function (txApp) { e.next(); e.app = txApp; e.next(); }); });',
    // A conditional assignment of the same transaction app keeps the exemption.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; if (retry) { e.app = txApp; } e.app.save(a); }); });',
    // The reassigned app belongs to another event object.
    'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; const other = {}; other.app = cached; e.app.save(a); }); });',
  ],
  invalid: [
    { code: "$app.runInTransaction((tx) => { $app.save(record); });", errors: [{ messageId: "globalApp" }] },
    {
      // A hoisted function runs where it is called: here before the transaction app is in place.
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { write(); e.app = txApp; function write() { e.app.save(r); } }); });',
      errors: [{ messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e.app = txApp; e["app"] = cached; e.app.save(r); }); });',
      errors: [{ messageId: "outerApp" }, { messageId: "outerApp" }],
    },
    {
      code: 'onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e["app"].save(r); }); });',
      errors: [{ messageId: "outerApp" }],
    },
    {
      code: "onRecordCreateRequest((e) => { e[`app`].runInTransaction((txApp) => { $app.save(r); }); });",
      errors: [{ messageId: "globalApp" }],
    },
    {
      code: "onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { e[`app`].save(r); }); });",
      errors: [{ messageId: "outerApp" }],
    },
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
      errors: [{ messageId: "outerApp", line: 1, column: 105 }],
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

const hook = (body: string) => `onRecordCreateRequest((e) => { e.app.runInTransaction((txApp) => { ${body} }); });`;

/** Each snippet is the first place in the body, after the previous one, that must be reported as the outer app. */
const reports = (body: string, ...snippets: string[]) => {
  const code = hook(body);
  let from = code.indexOf(body);
  const errors = snippets.map((snippet) => {
    const index = code.indexOf(snippet, from);
    if (index < 0) throw new Error(`${snippet} is not in ${body}`);
    from = index + 1;
    return { messageId: "outerApp", line: 1, column: index + 1 };
  });
  return { code, errors };
};

const dominated = [
  // Later statements of the same block and the blocks nested in them.
  hook("if (ok) { e.app = txApp; e.next(); e.app.save(a); if (more) { e.app.save(b); } }"),
  hook("if (ok) { log(); } else { e.app = txApp; e.app.save(a); }"),
  hook("if (ok) e.app = txApp;"),
  hook("for (const r of rows) { e.app = txApp; e.app.save(r); }"),
  hook("while (next()) { e.app = txApp; for (const r of rows) { e.app.save(r); } }"),
  hook("try { e.app = txApp; e.app.save(a); } catch (error) { log(error); }"),
  hook("try { work(); } catch { e.app = txApp; e.app.save(a); } finally { e.app = txApp; e.app.save(b); }"),
  hook("switch (kind) { case 1: e.app = txApp; e.app.save(a); break; default: log(); }"),
  // The state before the block comes back after it.
  hook("e.app = txApp; if (retry) { e.app = txApp; } e.app.save(a); [1].forEach(() => { e.app.save(b); });"),
  // Every path to the join assigns, or leaves before it.
  hook("if (ok) { e.app = txApp; } else { e.app = txApp; } e.app.save(a);"),
  hook("if (ok) { e.app = txApp; } else if (stop) { return; } else { e.app = txApp; } e.app.save(a);"),
  hook("try { e.app = txApp; work(); } catch (error) { throw error; } e.app.save(a);"),
  hook("try { work(); } finally { e.app = txApp; } e.app.save(a);"),
  hook("switch (kind) { case 1: e.app = txApp; break; case 2: default: e.app = txApp; } e.app.save(a);"),
  hook("do { e.app = txApp; } while (e.app.save(a)); e.app.save(b);"),
  hook("done: { e.app = txApp; if (ok) break done; work(); } e.app.save(a);"),
];

const unsafe = [
  // Before the assignment.
  reports("if (ok) { e.app.save(a); e.app = txApp; e.next(); }", "e.app.save(a)"),
  reports("for (const r of rows) { e.app.save(r); e.app = txApp; }", "e.app.save(r)"),
  // After a block that assigns only on some paths.
  reports("if (ok) e.app = txApp; e.app.save(a);", "e.app.save(a)"),
  reports("if (ok) { e.app = txApp; } else { e.app.save(a); } e.app.save(b);", "e.app.save(a)", "e.app.save(b)"),
  reports("for (const r of rows) { e.app = txApp; } e.app.save(a);", "e.app.save(a)"),
  reports("try { e.app = txApp; } catch { e.app.save(a); } e.app.save(b);", "e.app.save(a)", "e.app.save(b)"),
  reports("try { e.app = txApp; } finally { e.app.save(a); }", "e.app.save(a)"),
  reports("switch (kind) { case 1: e.app = txApp; case 2: e.app.save(a); break; } e.app.save(b);", "e.app.save(a)", "e.app.save(b)"),
  reports("switch (kind) { case 1: if (ok) break; e.app = txApp; break; default: e.app = txApp; } e.app.save(a);", "e.app.save(a)"),
  reports("do { if (ok) continue; e.app = txApp; } while (e.app.save(a)); e.app.save(b);", "e.app.save(a)", "e.app.save(b)"),
  reports("done: { if (ok) break done; e.app = txApp; } e.app.save(a);", "e.app.save(a)"),
  // Only a statement assigns on every path.
  reports("ok && (e.app = txApp); e.app.save(a);", "e.app = txApp", "e.app.save(a)"),
  // The assignment after another value is not reported, and at a join only the last value of each path counts.
  reports("if (ok) { e.app = cached; e.app = txApp; } else { e.app = txApp; } e.app.save(a);", "e.app = cached"),
  // Another value.
  reports("if (ok) { e.app = cached; e.app.save(a); }", "e.app = cached", "e.app.save(a)"),
  reports("if (ok) { const other = txApp; e.app = other; e.app.save(a); }", "e.app = other", "e.app.save(a)"),
  // A later reassignment, in the block, on a nested path, through a loop and at a join.
  reports("if (ok) { e.app = txApp; e.app.save(a); e.app = cached; e.app.save(b); }", "e.app = cached", "e.app.save(b)"),
  reports("e.app = txApp; if (ok) { e.app = txApp; e.app = cached; } e.app.save(a);", "e.app = cached", "e.app.save(a)"),
  reports("e.app = txApp; if (ok) { e.app = cached; e.app = txApp; } e.app.save(a);", "e.app = cached", "e.app.save(a)"),
  reports("for (const r of rows) { e.app = txApp; e.app.save(r); for (const s of r) { e.app.save(s); e.app = cached; } }", "e.app.save(s)", "e.app = cached"),
  reports("for (const r of rows) { e.app = txApp; e.app = cached; e.app.save(r); }", "e.app = cached", "e.app.save(r)"),
  reports("if (ok) { e.app = txApp; e.app = cached; } else { e.app = txApp; } e.app.save(a);", "e.app = cached", "e.app.save(a)"),
  // Nested functions are judged by the direct statements of the callback body alone.
  reports("if (ok) { e.app = txApp; rows.forEach((r) => { e.app.save(r); }); }", "e.app.save(r)"),
  reports("rows.forEach((r) => { e.app = txApp; e.app.save(r); }); e.app.save(a);", "e.app = txApp", "e.app.save(r)", "e.app.save(a)"),
  reports("if (ok) { e.app = txApp; } else { e.app = txApp; } rows.forEach((r) => { e.app.save(r); });", "e.app.save(r)"),
  reports("const swap = () => { e.app = cached; }; if (ok) { e.app = txApp; swap(); e.app.save(a); }", "e.app = cached", "e.app.save(a)"),
  // Shadowing: the assigned value or the event is another one.
  reports("if (ok) { const txApp = cached; e.app = txApp; e.app.save(a); }", "e.app = txApp", "e.app.save(a)"),
  reports("if (ok) { const e = {}; e.app = txApp; } e.app.save(a);", "e.app.save(a)"),
  reports("if (ok) { other.app = txApp; e.app.save(a); }", "e.app.save(a)"),
];

jsvmTester.run("no-global-app-in-transaction (dominance)", asRule(rule), { valid: dominated, invalid: unsafe });

const cjsHook = (body: string) =>
  `onRecordCreateRequest((e) => { const q = require("pb-query/jsvm"); const outer = q.createContext(e.app); const query = q.createDbx(e.app).select(POSTS.id).from(POSTS); const app = e.app;\ne.app.runInTransaction((txApp) => { ${body} }); });`;

scriptTester.run("no-global-app-in-transaction (dominance, CommonJS)", asRule(rule), {
  valid: [cjsHook("if (ok) { e.app = txApp; q.createContext(e.app).records.create(POSTS, data); e.next(); }")],
  invalid: [
    {
      code: cjsHook("if (ok) { e.app = txApp; outer.records.create(POSTS, data); query.fetch(); app.save(a); $app.save(b); }"),
      errors: [
        { messageId: "outerAdapter", line: 2, column: 62 },
        { messageId: "outerQuery", line: 2, column: 97 },
        { messageId: "outerApp", line: 2, column: 112 },
        { messageId: "globalApp", line: 2, column: 125 },
      ],
    },
  ],
});

it("accepts the moderation hook, which assigns the transaction app inside an if block [api:jsvm.lint.event-app-assignment]", () => {
  const lint = (code: string) =>
    new Linter().verify(code, [
      {
        languageOptions: { sourceType: "script", globals: Object.fromEntries(JSVM_GLOBALS.map((name) => [name, "readonly" as const])) },
        plugins: { pb: { rules: { "no-global-app-in-transaction": asRule(rule) } } },
        rules: { "pb/no-global-app-in-transaction": "error" },
      },
    ]);
  const source = readFileSync(`${fixturesDir}moderation.pb.js`, "utf8");
  expect(source).not.toContain("eslint-disable");
  expect(lint(source)).toEqual([]);

  const early = source.replace("      e.app = txApp;\n", "      e.app.save(e.record);\n      e.app = txApp;\n");
  expect(lint(early).map(({ messageId, line, column }) => ({ messageId, line, column }))).toEqual([{ messageId: "outerApp", line: 7, column: 7 }]);
});
