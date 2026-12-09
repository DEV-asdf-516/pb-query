import { collection, f, table } from "../src/index.js";

export interface MemberRecord {
  id: string;
  nickname: string;
}

export const MEMBERS = collection("members", "auth", {
  id: f.text({ required: true }),
  email: f.email({ hidden: true }),
  password: f.password({ hidden: true }),
  nickname: f.text({ required: true }),
  level: f.number(),
});

export const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  body: f.editor(),
  score: f.number(),
  published: f.bool(),
  publish_at: f.date(),
  created: f.autodate(),
  status: f.select(["draft", "review", "live"]),
  tags: f.select(["news", "guide"], { multi: true }),
  author: f.relation<MemberRecord, "members">("members"),
  editors: f.relation<MemberRecord, "members">("members", { multi: true }),
  cover: f.file(),
  attachments: f.file({ multi: true }),
  meta: f.json<{ views: number }>(),
  location: f.geoPoint(),
});

export const DAILY_TOTALS = table("daily_totals", {
  day: f.date(),
  total: f.number(),
});
