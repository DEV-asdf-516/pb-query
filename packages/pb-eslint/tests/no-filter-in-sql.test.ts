import rule from "../src/rules/no-filter-in-sql.js";
import { asRule, jsvmTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase();';

jsvmTester.run("no-filter-in-sql", asRule(rule), {
  valid: [
    '$dbx.exp("score > {:s}", { s: 1 });',
    '$dbx.exp("title || {:suffix} = {:t}", { suffix: "x", t: "y" });',
    `${sdk} const f = pb.filter("a = {:a}", { a }); pb.collection("posts").getList(1, 1, { filter: f });`,
    `${sdk} other.exp(pb.filter("a ~ {:a}", { a }));`,
    // Const bindings are only followed within the same function.
    `${sdk} const f = pb.filter("a = {:a}", { a }); function run() { return $dbx.exp(f); }`,
    '$app.findRecordsByFilter("posts", "author = @request.auth.id && tags ?= \'news\'");',
  ],
  invalid: [
    { code: `${sdk} $dbx.exp(pb.filter("title ~ {:t}", { t }));`, errors: [{ messageId: "filterInSql" }] },
    { code: `${sdk} const f = pb.filter("a = {:a}", { a }); const g = f; $app.db().newQuery(g).execute();`, errors: [{ messageId: "filterInSql" }] },
    { code: '$dbx.exp("author = @request.auth.id");', errors: [{ messageId: "filterInSql" }] },
    { code: "$dbx.exp(\"tags ?= 'news' && published = true\");", errors: [{ messageId: "filterInSql" }] },
    {
      code: 'routerAdd("GET", "/x", (e) => { const q = e.app.db().select("id").from("posts"); q.where("editors:length > 0"); });',
      errors: [{ messageId: "filterInSql" }],
    },
  ],
});
