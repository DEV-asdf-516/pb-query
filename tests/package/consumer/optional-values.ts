// REQ-008: edit, clear and set again the optional category of a notice, without casts.
import { collection, f } from "pb-query";
import { createContext, createRecordSql, type JsvmApp, type JsvmCreateOf, type JsvmUpdateOf, type ReadOf } from "pb-query/jsvm";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <T extends true>(equal: T): T => equal;

const NOTICES = collection("notices", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  category: f.select(["hr", "deployment", "event"]),
  status: f.select(["draft", "published"], { required: true }),
  channels: f.select(["mail", "web"], { multi: true }),
});
type Category = "hr" | "deployment" | "event" | "";

same<Equal<ReadOf<typeof NOTICES>["category"], Category>>(true);
same<Equal<ReadOf<typeof NOTICES>["status"], "draft" | "published">>(true);
same<Equal<ReadOf<typeof NOTICES>["channels"], ("mail" | "web")[]>>(true);

export function editNotice(app: JsvmApp, id: string, data: JsvmUpdateOf<typeof NOTICES>): Category | null {
  const notice = createRecordSql(app).from(NOTICES).where(NOTICES.id.eq(id)).fetchFirst();
  if (notice === null) return null;
  const ctx = createContext(app);
  ctx.records.update(NOTICES, notice, data);
  ctx.records.update(NOTICES, notice, { category: "hr" });
  ctx.records.update(NOTICES, notice, { status: "published" });
  return ctx.records.update(NOTICES, notice, { category: "" }).category;
}

export const clearAll: JsvmUpdateOf<typeof NOTICES> = { category: "", channels: [] };
export const uncategorized: JsvmCreateOf<typeof NOTICES> = { title: "t", status: "draft", category: "" };

export function refused(app: JsvmApp, id: string): void {
  const { records } = createContext(app);
  // @ts-expect-error: not a category
  records.update(NOTICES, id, { category: "other" });
  // @ts-expect-error: a required select has no empty value
  records.update(NOTICES, id, { status: "" });
  // @ts-expect-error: a required select has no empty value
  records.create(NOTICES, { title: "t", status: "" });
  // @ts-expect-error: the empty value is the empty string
  records.update(NOTICES, id, { category: null });
  // @ts-expect-error: a multiple select is cleared with an empty array
  records.update(NOTICES, id, { channels: "" });
  // @ts-expect-error: an empty string is no element of a multiple select
  records.update(NOTICES, id, { channels: [""] });
}
