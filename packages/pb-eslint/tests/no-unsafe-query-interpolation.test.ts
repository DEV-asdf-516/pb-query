import rule from "../src/rules/no-unsafe-query-interpolation.js";
import { asRule, jsvmTester, typedFile, typedTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase("http://127.0.0.1:8090");';

jsvmTester.run("no-unsafe-query-interpolation", asRule(rule), {
  valid: [
    '$app.findRecordsByFilter("posts", "title = {:t}", "", 10, 0, { t: title });',
    `${sdk} pb.filter("title = {:t}", { t: title });`,
    `${sdk} pb.collection("posts").getList(1, 20, { filter: pb.filter("a = {:a}", { a }) });`,
    '$dbx.exp("score > " + "1");',
    "$dbx.exp(`score > 1`);",
    // Unrelated receivers with the same method names.
    "other.where(`id = ${id}`); knex.select(`${col}`); repo.save(`${x}`); lib.exp(`${a}`); client.filter(`a = ${b}`);",
    // A shadowed $app is not the PocketBase app.
    "function run($app) { return $app.findRecordsByFilter('posts', `title = ${t}`); }",
    // Values passed separately are not interpolation.
    `${sdk} pb.collection("posts").getFirstListItem(filterText);`,
  ],
  invalid: [
    {
      code: "$app.findRecordsByFilter('posts', `title = '${title}'`);",
      errors: [{ messageId: "unsafeInterpolation", data: { target: "filter" } }],
    },
    {
      code: `${sdk} pb.collection("posts").getList(1, 20, { filter: "title = '" + title + "'" });`,
      errors: [{ messageId: "unsafeInterpolation", data: { target: "filter" } }],
    },
    {
      code: 'const PB = require("pocketbase"); const client = new PB(); client.collection("p").getFullList({ filter: `a = ${b}` });',
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      code: 'const { default: Client } = require("pocketbase"); const c = new Client(); c.filter(`a = ${b}`);',
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      code: 'import { default as PB } from "pocketbase"; export const pb = new PB(); const alias = pb; alias.collection("p").getFirstListItem(`id = ${id}`);',
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      code: 'routerAdd("GET", "/x", (e) => { const rows = arrayOf(new DynamicModel({ id: "" })); e.app.db().newQuery(`SELECT id FROM posts WHERE id = ${e.request.pathValue("id")}`).all(rows); });',
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
    {
      code: "$app.runInTransaction((tx) => { tx.findFirstRecordByFilter('posts', 'id = ' + id); });",
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    { code: '$dbx.exp("id = " + id);', errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }] },
    {
      code: 'const q = $app.db().select("id").from("posts"); q.where("title = \'" + title + "\'");',
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      code: "migrate((app) => { app.db().newQuery(`DELETE FROM ${table}`).execute(); });",
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    // Query text built first and passed through const bindings.
    {
      code: "const q = `id = '${id}'`; $app.findRecordsByFilter('posts', q);",
      errors: [{ messageId: "unsafeInterpolation", data: { target: "filter" } }],
    },
    {
      code: 'const sql = "SELECT id FROM posts WHERE id = " + id; const text = sql; $app.db().newQuery(text).all(rows);',
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
  ],
});

typedTester.run("no-unsafe-query-interpolation (type-aware)", asRule(rule), {
  valid: [
    {
      filename: typedFile,
      code: `${sdk} declare const limit: 10 | 20; pb.filter(\`score > \${limit}\`);`,
    },
  ],
  invalid: [
    {
      // String literal types are never exempt: even operator-free members can change the statement.
      filename: typedFile,
      code: 'declare const id: "1" | "1 OR 1=1"; $app.db().newQuery(`DELETE FROM posts WHERE id = ${id}`).execute();',
      errors: [{ messageId: "unsafeInterpolation", data: { target: "sql" } }],
    },
    {
      filename: typedFile,
      code: `${sdk} declare const dir: "asc" | "desc"; pb.filter(\`created \${dir}\`);`,
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      filename: typedFile,
      code: `${sdk} declare const status: string; pb.filter(\`status = '\${status}'\`);`,
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      filename: typedFile,
      code: `${sdk} declare const status: "draft" | string; pb.filter("status = " + status);`,
      errors: [{ messageId: "unsafeInterpolation" }],
    },
    {
      // A literal union is constant but can still break out of the quoted value.
      filename: typedFile,
      code: `${sdk} declare const status: "draft" | "x' || id != '"; pb.filter(\`status = '\${status}'\`);`,
      errors: [{ messageId: "unsafeInterpolation" }],
    },
  ],
});
