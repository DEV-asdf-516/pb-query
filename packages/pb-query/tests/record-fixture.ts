import { collection, f, table } from "../src/index.js";

export interface TeamRecord {
  id: string;
  title: string;
}
export interface MemberRecord {
  id: string;
  nickname: string;
  team: string;
}
export interface PostRecord {
  id: string;
  title: string;
}

export const TEAMS = collection("teams", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
});

export const MEMBERS = collection("members", "auth", {
  id: f.text({ required: true }),
  email: f.email({ hidden: true }),
  password: f.password({ hidden: true }),
  nickname: f.text({ required: true }),
  team: f.relation<TeamRecord, "teams">("teams"),
});

export const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  created: f.autodate(),
  tags: f.select(["news", "guide"], { multi: true }),
  author: f.relation<MemberRecord, "members">("members"),
  editors: f.relation<MemberRecord, "members">("members", { multi: true }),
  meta: f.json<{ views: number }>(),
});

export const COMMENTS = collection("comments", "base", {
  id: f.text({ required: true }),
  post: f.relation<PostRecord, "posts">("posts"),
  message: f.text(),
});

export const DAILY_TOTALS = table("daily_totals", {
  day: f.date(),
  total: f.number(),
});
