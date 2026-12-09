import rule from "../src/rules/prefer-query-builder.js";
import { asRule, jsvmTester } from "./rule-tester.js";

jsvmTester.run("prefer-query-builder", asRule(rule), {
  valid: [
    '$app.db().select("id", "lower(title) AS t").from(POSTS).where($dbx.exp("score > {:s}", { s })).all(rows);',
    '$app.db().newQuery("SELECT id FROM posts UNION SELECT id FROM comments").all(rows);',
    '$app.db().newQuery("WITH t AS (SELECT 1) SELECT * FROM t").all(rows);',
    '$app.db().newQuery("SELECT rowid FROM posts_fts WHERE posts_fts MATCH {:q}").bind({ q }).all(rows);',
    '$app.db().newQuery("PRAGMA table_info(posts)").all(rows); $app.db().newQuery("EXPLAIN QUERY PLAN SELECT 1").all(rows);',
    { code: '$app.db().newQuery("SELECT * FROM posts_tree").all(rows);', options: [{ allowPatterns: ["posts_tree"] }] },
    // Unrelated receivers with the same method name.
    'db.newQuery("SELECT 1"); other.newQuery(sql);',
  ],
  invalid: [
    { code: '$app.db().newQuery("SELECT id, lower(title) FROM posts").all(rows);', errors: [{ messageId: "preferBuilder" }] },
    { code: 'migrate((app) => { app.db().newQuery(sqlText).execute(); });', errors: [{ messageId: "preferBuilder" }] },
    {
      code: 'routerAdd("GET", "/x", (e) => { const db = e.app.db(); db.newQuery(`UPDATE posts SET score = 0 WHERE id = {:id}`).bind({ id }).execute(); });',
      errors: [{ messageId: "preferBuilder" }],
    },
    // Custom patterns replace the defaults.
    {
      code: '$app.db().newQuery("SELECT 1 UNION SELECT 2").all(rows);',
      options: [{ allowPatterns: ["posts_tree"] }],
      errors: [{ messageId: "preferBuilder" }],
    },
  ],
});
