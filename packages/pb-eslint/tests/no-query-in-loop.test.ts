import rule from "../src/rules/no-query-in-loop.js";
import { asRule, jsvmTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase();';

jsvmTester.run("no-query-in-loop", asRule(rule), {
  valid: [
    // save() in a loop is not reported by default.
    "for (const record of records) { $app.save(record); }",
    `${sdk} for (const item of items) { await pb.collection("posts").create(item); }`,
    // The iterable and init clauses run once.
    "for (const r of $app.findRecordsByFilter(POSTS, \"id != ''\")) { r.set(\"n\", 1); }",
    "for (let rows = $app.findAllRecords(POSTS), i = 0; i < 3; i++) { use(rows); }",
    // A function declared in a loop body is not called per iteration by the loop itself.
    "for (const id of ids) { handlers.push(() => $app.findRecordById(POSTS, id)); }",
    // Unrelated receivers with the same method names, and SQL functions.
    "for (const id of ids) { repo.getOne(id); client.findRecordById(POSTS, id); }",
    "items.map((i) => other.collection(POSTS).getOne(i));",
    '$app.db().select("lower(title)", "count(*)").from(POSTS).all(rows);',
    // Building a query is not running it.
    'const qs = ids.map((id) => $app.db().select("id").from(POSTS).where($dbx.hashExp({ id })));',
    "for (const id of ids) { queries.push($app.recordQuery(POSTS).where($dbx.hashExp({ id }))); }",
    // dbx writes are only reported with includeWrites.
    'for (const id of ids) { $app.db().delete(POSTS, $dbx.hashExp({ id })).execute(); }',
  ],
  invalid: [
    { code: "for (const id of ids) { $app.findRecordById(POSTS, id); }", errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }] },
    { code: `${sdk} await Promise.all(ids.map((id) => pb.collection(POSTS).getOne(id)));`, errors: [{ messageId: "queryInLoop" }] },
    { code: 'while (more) { const rows = $app.db().select("id").from(POSTS).all(r); }', errors: [{ messageId: "queryInLoop", data: { method: "all" } }] },
    { code: 'ids.forEach(function (id) { $app.db().newQuery("SELECT 1").all(rows); });', errors: [{ messageId: "queryInLoop", data: { method: "all" } }] },
    {
      // A builder bound before the loop and executed in it still queries per iteration.
      code: 'const q = $app.db().select("id").from(POSTS); for (const id of ids) { q.one(row); }',
      errors: [{ messageId: "queryInLoop", data: { method: "one" } }],
    },
    {
      code: 'routerAdd("GET", "/x", (e) => { for (let i = 0; i < 3; i++) { e.app.recordQuery(POSTS).all(rows); } });',
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }],
    },
    {
      // recordQuery() returns a select builder; running it per iteration is the N+1.
      code: "const q = $app.recordQuery(POSTS); for (const id of ids) { q.all(rows); }",
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }],
    },
    {
      code: "for (const id of ids) { $app.recordQuery(POSTS).where($dbx.hashExp({ id })).rows(); }",
      errors: [{ messageId: "queryInLoop", data: { method: "rows" } }],
    },
    {
      code: 'ids.forEach((id) => { $app.db().select("id").from(POSTS).where($dbx.hashExp({ id })).model(id, post); });',
      errors: [{ messageId: "queryInLoop", data: { method: "model" } }],
    },
    {
      code: `${sdk} do { await pb.collection(POSTS).getFullList(); } while (again);`,
      errors: [{ messageId: "queryInLoop", data: { method: "getFullList" } }],
    },
    {
      code: `for (const record of records) { $app.save(record); } ${sdk} items.forEach((item) => pb.collection(POSTS).create(item));`,
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "save" } }, { messageId: "writeInLoop", data: { method: "create" } }],
    },
    {
      code: 'for (const id of ids) { $app.db().delete(POSTS, $dbx.hashExp({ id })).execute(); }',
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "execute" } }],
    },
  ],
});
