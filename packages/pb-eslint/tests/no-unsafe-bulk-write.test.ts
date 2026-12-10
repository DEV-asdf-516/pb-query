import rule from "../src/rules/no-unsafe-bulk-write.js";
import { expect, it } from "vitest";
import { asRule, jsvmTester } from "./rule-tester.js";

it("dynamicCondition recommends bound $dbx.exp params or pb-query builders, not $dbx.hashExp alone", () => {
  const message = rule.meta.messages.dynamicCondition;
  expect(message).toMatch(/\$dbx\.exp text with bound \{:params\}/);
  expect(message).toMatch(/pb-query update\/delete builder/);
  expect(message).not.toMatch(/hashExp/);
});

jsvmTester.run("no-unsafe-bulk-write", asRule(rule), {
  valid: [
    '$app.db().update(POSTS, { score: 0 }, $dbx.hashExp({ id })).execute();',
    '$app.db().delete(POSTS, $dbx.exp("created < {:before}", { before })).execute();',
    'const cond = $dbx.hashExp({ author: id }); $app.db().delete(POSTS, cond).execute();',
    '$app.db().newQuery("UPDATE posts SET score = lower(title) WHERE id = {:id}").bind({ id }).execute();',
    '$app.db().newQuery("DELETE FROM posts WHERE created < {:t}").bind({ t }).execute();',
    '$app.db().newQuery("DELETE FROM posts /* old rows */ WHERE note = \'it\'\'s\' -- done").execute();',
    'const WHERE = "id = {:id}"; $app.db().delete(POSTS, $dbx.exp(WHERE, { id })).execute();',
    // Subqueries are allowed when the outer statement has its own WHERE.
    '$app.db().newQuery("UPDATE posts SET score = (SELECT MAX(score) FROM posts) WHERE id = {:id}").bind({ id }).execute();',
    '$app.db().newQuery("DELETE FROM posts WHERE id IN (SELECT post FROM flags WHERE kind = {:k})").bind({ k }).execute();',
    '$app.db().newQuery("WITH old AS (SELECT id FROM posts WHERE created < {:t}) DELETE FROM posts WHERE id IN (SELECT id FROM old)").bind({ t }).execute();',
    // Conditions that cannot be judged statically are not reported.
    "$app.db().delete(POSTS, conditionFor(id)).execute();",
    // Record saves are never pushed toward bulk SQL.
    "for (const r of records) { $app.save(r); } $app.delete(record);",
    // Unrelated receivers with the same method names.
    'knex.delete("posts"); other.update("posts", {}, {}); db.newQuery("DELETE FROM posts");',
  ],
  invalid: [
    { code: "$app.db().delete(POSTS).execute();", errors: [{ messageId: "emptyCondition", data: { method: "delete" } }] },
    { code: "$app.db().update(POSTS, { score: 0 }, $dbx.hashExp({})).execute();", errors: [{ messageId: "emptyCondition", data: { method: "update" } }] },
    { code: "$app.db().update(POSTS, { score: 0 }, {}).execute();", errors: [{ messageId: "emptyCondition" }] },
    { code: '$app.db().delete(POSTS, $dbx.exp("")).execute();', errors: [{ messageId: "emptyCondition" }] },
    { code: "$app.db().delete(POSTS, $dbx.exp(`id = '${id}'`)).execute();", errors: [{ messageId: "dynamicCondition" }] },
    {
      code: 'migrate((app) => { const where = $dbx.exp(text); app.db().update(POSTS, { score: 0 }, where).execute(); });',
      errors: [{ messageId: "dynamicCondition" }],
    },
    { code: '$app.db().newQuery("DELETE FROM posts").execute();', errors: [{ messageId: "missingWhere", data: { method: "DELETE" } }] },
    { code: "$app.db().newQuery(`update posts set score = 0`).execute();", errors: [{ messageId: "missingWhere", data: { method: "UPDATE" } }] },
    // WHERE inside comments or quoted text does not restrict anything.
    { code: '$app.db().newQuery("DELETE FROM posts /* WHERE id = 123 */").execute();', errors: [{ messageId: "missingWhere", data: { method: "DELETE" } }] },
    { code: '$app.db().newQuery("DELETE FROM posts -- WHERE id = 123").execute();', errors: [{ messageId: "missingWhere" }] },
    { code: '$app.db().newQuery("UPDATE posts SET note = \'no WHERE here\'").execute();', errors: [{ messageId: "missingWhere", data: { method: "UPDATE" } }] },
    { code: '$app.db().newQuery("/* cleanup */ DELETE FROM posts").execute();', errors: [{ messageId: "missingWhere", data: { method: "DELETE" } }] },
    // A WHERE inside a subquery, CTE or another statement does not restrict the outer UPDATE/DELETE.
    {
      code: '$app.db().newQuery("UPDATE posts SET score = (SELECT MAX(score) FROM posts WHERE score > 1)").execute();',
      errors: [{ messageId: "missingWhere", data: { method: "UPDATE" } }],
    },
    {
      code: '$app.db().newQuery("WITH old AS (SELECT id FROM posts WHERE created < {:t}) DELETE FROM posts").bind({ t }).execute();',
      errors: [{ messageId: "missingWhere", data: { method: "DELETE" } }],
    },
    {
      code: '$app.db().newQuery("DELETE FROM posts WHERE id = {:id}; DELETE FROM comments").bind({ id }).execute();',
      errors: [{ messageId: "missingWhere", data: { method: "DELETE" } }],
    },
  ],
});
