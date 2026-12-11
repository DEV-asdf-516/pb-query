import { collection, dateToMs, f, nameOf } from "pb-query";
import { createDbx, type JsvmDbApp } from "pb-query/jsvm";

const EVENTS = collection("ph_events", "base", {
  id: f.text({ required: true }),
  label: f.text({ required: true }),
  when: f.date(),
  created: f.autodate(),
});

/** Stored date and autodate text read through SQL, converted in the JSVM with dateToMs. */
export function run(app: JsvmDbApp): unknown {
  try {
    const rows = createDbx(app).select(EVENTS.label, EVENTS.when, EVENTS.created).from(EVENTS).orderBy(EVENTS.label.asc()).fetch();
    return {
      table: nameOf(EVENTS),
      rows: rows.map((row) => ({ label: row.label, when: row.when, whenMs: dateToMs(row.when), created: row.created, createdMs: dateToMs(row.created) })),
    };
  } catch (error) {
    return { error: String(error) };
  }
}
