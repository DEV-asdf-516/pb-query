import { collection, f } from "pb-query";
import { via } from "pb-query/filter";
import { createRecords, type JsvmApp } from "pb-query/jsvm";

const AUTHORS = collection("br_authors", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
const BOOKS = collection("br_books", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  author: f.relation<{ id: string; name: string }, "br_authors">("br_authors"),
});
const PROFILES = collection("br_profiles", "base", {
  id: f.text({ required: true }),
  bio: f.text(),
  author: f.relation<{ id: string; name: string }, "br_authors", { readonly unique: true }>("br_authors", { unique: true }),
});

/** Back-relation expands through the JSVM Record API adapter (no API rules apply to e.app). */
export function run(app: JsvmApp): unknown {
  try {
    return createRecords(app)
      .select(AUTHORS.name)
      .from(AUTHORS)
      .expand(via(BOOKS.author), { select: [BOOKS.title] })
      .expand(via(PROFILES.author), { select: [PROFILES.bio] })
      .orderBy(AUTHORS.name.asc())
      .fetchAll();
  } catch (error) {
    return { error: String(error) };
  }
}
