import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { META, collection, f, type AnyTable, type FieldBase } from "../../../packages/pb-query/src/index.js";
import { startPocketBase } from "../support/server.js";

const MEMBERS = collection("members", "auth", {
  id: f.text({ required: true }),
  password: f.password({ required: true, hidden: true }),
  tokenKey: f.text({ required: true, hidden: true }),
  email: f.email({ required: true }),
  emailVisibility: f.bool(),
  verified: f.bool(),
  nickname: f.text({ required: true }),
  level: f.number(),
  avatar: f.file(),
  created: f.autodate(),
  updated: f.autodate(),
});

const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  body: f.editor(),
  contact: f.email(),
  link: f.url(),
  score: f.number(),
  published: f.bool(),
  publish_at: f.date(),
  status: f.select(["draft", "review", "live"]),
  tags: f.select(["news", "guide", "release", "misc"], { multi: true }),
  author: f.relation("members"),
  team: f.relation("teams"),
  editors: f.relation("members", { multi: true }),
  cover: f.file(),
  attachments: f.file({ multi: true }),
  meta: f.json(),
  location: f.geoPoint(),
  created: f.autodate(),
  updated: f.autodate(),
});

function expectedColumns(table: AnyTable): { name: string; type: string; notnull: number }[] {
  return Object.values(table as unknown as Record<string, FieldBase>)
    .map(({ node }) => ({ name: node.name, type: node.spec.sqlType, notnull: node.spec.notNull ? 1 : 0 }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

describe("SQL storage mapping on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;

  beforeAll(async () => {
    server = await startPocketBase();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it.each([
    ["members", MEMBERS],
    ["posts", POSTS],
  ] as const)("matches PRAGMA table_info for %s", async (_, table) => {
    const response = await fetch(`${server.url}/api/pb-query-test/table-info/${table[META].name}`, {
      headers: { Authorization: server.superuserToken },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expectedColumns(table));
  });
});
