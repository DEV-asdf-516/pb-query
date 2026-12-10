import rule from "../src/rules/prefer-typed-fields.js";
import { asRule, jsvmTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase();';

jsvmTester.run("prefer-typed-fields", asRule(rule), {
  valid: [
    `${sdk} import { POSTS } from "./schema.js"; pb.collection(POSTS.name).getList(1, 20);`,
    '$app.findRecordById(POSTS_NAME, id);',
    '$app.db().select("id").from(TABLE).all(rows);',
    '$app.db().select("p.id").from(POSTS).join("LEFT JOIN", MEMBERS, $dbx.exp("m.id = p.author")).all(rows);',
    // Unrelated receivers with the same method names.
    'client.collection("posts"); repo.findRecordById("posts", id); knex.select("id").from("posts");',
    // A shadowed $app is not the PocketBase app.
    'function run($app) { return $app.findRecordById("posts", id); }',
    { code: `${sdk} pb.collection("users").authWithPassword(e, p);`, options: [{ allow: ["users"] }] },
    // Field names, filters and SQL functions are not collection names.
    '$app.findRecordsByFilter(POSTS, "title = {:t}", "-created", 10, 0, { t });',
    '$app.db().select("lower(title) AS t").from(POSTS).all(rows);',
    // Migrations cannot import schema objects, so names inside migrate() up and down callbacks stay literal.
    'migrate((app) => { app.save(app.findCollectionByNameOrId("posts")); }, (app) => { app.delete(app.findCollectionByNameOrId("posts")); });',
    'migrate(function (app) { [1, 2].forEach(() => app.db().select("id").from("posts").all(rows)); });',
  ],
  invalid: [
    { code: `${sdk} pb.collection("posts").getList(1, 20);`, errors: [{ messageId: "literalName", data: { name: "posts" } }] },
    { code: '$app.findRecordsByFilter("posts", "id != \'\'");', errors: [{ messageId: "literalName" }] },
    { code: "$app.findCollectionByNameOrId(`members`);", errors: [{ messageId: "literalName", data: { name: "members" } }] },
    { code: 'routerAdd("GET", "/x", (e) => e.app.recordQuery("posts").all(rows));', errors: [{ messageId: "literalName" }] },
    {
      code: '$app.db().select("p.id").from("posts p").leftJoin("members m", $dbx.exp("m.id = p.author")).all(rows);',
      errors: [{ messageId: "literalName", data: { name: "posts p" } }, { messageId: "literalName", data: { name: "members m" } }],
    },
    {
      code: '$app.db().select("p.id").from(POSTS, "teams t").join("LEFT JOIN", "members m", $dbx.exp("m.id = p.author")).all(rows);',
      errors: [{ messageId: "literalName", data: { name: "teams t" } }, { messageId: "literalName", data: { name: "members m" } }],
    },
    {
      code: 'const posts = $app.findCollectionByNameOrId("posts"); migrate((app) => app.save(posts));',
      errors: [{ messageId: "literalName", data: { name: "posts" } }],
    },
    // Only functions passed directly to the global migrate() are exempt.
    { code: 'migrate(wrap(() => $app.findRecordById("posts", id)));', errors: [{ messageId: "literalName" }] },
    { code: 'function migrate(fn) { fn(); } migrate(() => $app.findRecordById("posts", id));', errors: [{ messageId: "literalName" }] },
    {
      code: `${sdk} pb.collection("users"); pb.collection("posts");`,
      options: [{ allow: ["users"] }],
      errors: [{ messageId: "literalName", data: { name: "posts" } }],
    },
  ],
});
