import rule from "../src/rules/no-unbounded-query.js";
import { asRule, jsvmTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase();';

jsvmTester.run("no-unbounded-query", asRule(rule), {
  valid: [
    `${sdk} pb.collection(POSTS).getFullList({ filter: pb.filter("author = {:a}", { a }) });`,
    `${sdk} pb.collection(POSTS).getFullList(200, { filter: "published = true" });`,
    `${sdk} pb.collection(POSTS).getFullList({ "filter": "published = true" });`,
    // Options that cannot be read statically are not judged.
    `${sdk} pb.collection(POSTS).getFullList(options); pb.collection(POSTS).getFullList({ ...options });`,
    '$app.findRecordsByFilter(POSTS, "published = true", "-created", 50, 0);',
    '$app.db().select("id", "lower(title)").from(POSTS).limit(20).all(rows);',
    'const q = $app.db().select("id").from(POSTS); q.limit(10); q.all(rows);',
    // The last limit() before the execution decides.
    'const q = $app.db().select("id").from(POSTS); q.limit(-1); q.limit(10); q.all(rows);',
    'const q = $app.db().select("id").from(POSTS); const alias = q; q.limit(-1); alias.limit(10); q.all(rows);',
    '$app.db().select("id").from(POSTS).limit(50).rows();',
    // recordQuery() chains are not checked.
    '$app.recordQuery(POSTS).select("id").all(rows);',
    '$app.db().select("id").from(POSTS).one(row);',
    '$app.db().newQuery("SELECT id FROM posts").all(rows);',
    // Unrelated receivers with the same method names.
    "client.getFullList(); other.select('id').all(); repo.findRecordsByFilter(POSTS, '', '', 0);",
  ],
  invalid: [
    { code: `${sdk} pb.collection(POSTS).getFullList();`, errors: [{ messageId: "fullListWithoutFilter" }] },
    { code: `${sdk} pb.collection(POSTS).getFullList({ sort: "-created" });`, errors: [{ messageId: "fullListWithoutFilter" }] },
    { code: '$app.findRecordsByFilter(POSTS, "published = true", "-created", 0, 0);', errors: [{ messageId: "zeroLimit" }] },
    { code: '$app.findRecordsByFilter(POSTS, "published = true", "-created", -1, 0);', errors: [{ messageId: "zeroLimit" }] },
    // A negative limit means no limit in dbx.
    { code: '$app.db().select("id").from(POSTS).limit(-1).all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    // dbx limit() overwrites the previous value, so a later limit(-1) removes an earlier bound.
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: '$app.db().select("id").from(POSTS).limit(10).limit(-1).all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: 'const q = $app.db().select("id").from(POSTS).limit(10); q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const r = q.limit(10); q.limit(-1); r.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const alias = q; q.limit(10); alias.limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const a = q; const b = q; q.limit(10); b.limit(-1); a.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const r = q.where($dbx.exp("1 = 1")); q.limit(10); r.limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); q.orderBy("id").limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const r = q?.orderBy("id"); q.limit(10); r?.limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    { code: '$app.db().select("id").from(POSTS).orderBy("created DESC").all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: '$app.db().select("id").from(POSTS).rows();', errors: [{ messageId: "selectWithoutLimit", data: { method: "rows" } }] },
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); q.limit(-1); q.rows();', errors: [{ messageId: "selectWithoutLimit", data: { method: "rows" } }] },
    {
      // limit() after the execution does not bound the earlier all().
      code: 'const q = $app.db().select("id").from(POSTS); q.all(rows); q.limit(10);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      // limit() on an unrelated builder does not bound this one.
      code: 'const q = $app.db().select("id").from(POSTS); const other = $app.db().select("id").from(MEMBERS); other.limit(10); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const db = $app.db(); const q = db.select("id").from(POSTS); const other = db.select("id").from(MEMBERS); other.limit(10); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'routerAdd("GET", "/x", (e) => { const q = e.app.db().select("id").from(POSTS); const r = q.where($dbx.exp("1 = 1")); r.all(rows); });',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
  ],
});
