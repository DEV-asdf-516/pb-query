import { join } from "node:path";
import rule from "../src/rules/layer-boundaries.js";
import { asRule, plainTester } from "./rule-tester.js";

const file = (path: string) => join(process.cwd(), path);
const layers = [
  { name: "ui", files: ["app/ui/**"] },
  { name: "service", files: ["app/service/**/*.js"] },
  { name: "data", files: ["app/data/**"] },
];
const options = [{ layers, allow: [{ from: "ui", to: ["service"] }, { from: "service", to: ["data"] }], dbAccess: ["data"] }];

plainTester.run("layer-boundaries", asRule(rule), {
  valid: [
    { filename: file("app/ui/page.js"), code: 'import { list } from "../service/posts.js";', options },
    { filename: file("app/service/posts.js"), code: 'import { rows } from "../data/posts"; import { fmt } from "./fmt.js";', options },
    { filename: file("app/data/posts.js"), code: '$app.findRecordById(POSTS, id); $app.db().select("id").from(POSTS).all(r);', options },
    // Files outside every layer and bare package specifiers are not checked.
    { filename: file("scripts/seed.js"), code: 'import x from "../app/data/posts.js"; $app.save(r);', options },
    { filename: file("app/ui/page.js"), code: 'import PocketBase from "pocketbase"; const pb = new PocketBase(); pb.collection(POSTS).getList(1, 1);', options },
    // Without dbAccess, DB calls are not restricted; unrelated receivers never count.
    { filename: file("app/ui/page.js"), code: "$app.findRecordById(POSTS, id);", options: [{ layers, allow: [] }] },
    { filename: file("app/ui/page.js"), code: "repo.findRecordById(POSTS, id); other.db().select('id');", options },
  ],
  invalid: [
    {
      filename: file("app/ui/page.js"),
      code: 'import { rows } from "../data/posts.js";',
      options,
      errors: [{ messageId: "forbiddenImport", data: { from: "ui", to: "data" } }],
    },
    {
      filename: file("app/data/posts.js"),
      code: 'const svc = require("../service/posts.js"); export * from "../ui/page.js";',
      options,
      errors: [{ messageId: "forbiddenImport", data: { from: "data", to: "service" } }, { messageId: "forbiddenImport", data: { from: "data", to: "ui" } }],
    },
    {
      filename: file("app/service/posts.js"),
      code: 'routerAdd("GET", "/x", (e) => e.app.findRecordsByFilter(POSTS, "")); $app.db().select("id").from(POSTS).all(r);',
      options,
      errors: [
        { messageId: "dbAccess", data: { layer: "service", method: "findRecordsByFilter", allowed: "data" } },
        { messageId: "dbAccess", data: { layer: "service", method: "db", allowed: "data" } },
      ],
    },
  ],
});
