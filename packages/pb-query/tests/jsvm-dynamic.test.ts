import { describe, expect, it } from "vitest";
import { PbQueryError, collection, dynamicCollection, f, type GeoPoint } from "../src/index.js";
import { createRecords, getField, type JsvmApp, type JsvmWritableRecord } from "../src/jsvm.js";

type Live = { readonly kind: string; readonly value: unknown; readonly multi?: boolean; readonly hidden?: boolean };
const POINT: GeoPoint = { lon: 1, lat: 2 };
const FIELDS: { readonly [name: string]: Live } = {
  id: { kind: "text", value: "n1" },
  digits: { kind: "text", value: "123" },
  truth: { kind: "text", value: "true" },
  nothing: { kind: "text", value: "null" },
  empty: { kind: "text", value: "" },
  words: { kind: "text", value: "hello" },
  body: { kind: "editor", value: "<p>1</p>" },
  score: { kind: "number", value: 7 },
  active: { kind: "bool", value: true },
  starts: { kind: "date", value: "2026-01-02 03:04:05.000Z" },
  state: { kind: "select", value: "live" },
  marks: { kind: "select", value: ["a", "b"], multi: true },
  owner: { kind: "relation", value: "u1" },
  files: { kind: "file", value: ["a.txt"], multi: true },
  meta: { kind: "json", value: '{"n":1}' },
  unset: { kind: "json", value: "" },
  place: { kind: "geoPoint", value: POINT },
  secret: { kind: "text", value: "hidden value", hidden: true },
  password: { kind: "password", value: "hidden value", hidden: true },
  code: { kind: "password", value: "hidden value" },
  tokenKey: { kind: "text", value: "hidden value", hidden: true },
};
const VISIBLE = Object.keys(FIELDS).filter((name) => FIELDS[name]?.hidden !== true && name !== "code");

/** A finder that gives the one Record of a live collection count times; calls lists its getters, lookups the fields asked for by name. */
function stub(count = 1) {
  const calls: string[][] = [];
  const lookups: string[] = [];
  const natives = Object.keys(FIELDS).map((name) => {
    const { kind, multi = false, hidden = false } = FIELDS[name] as Live;
    return { getName: () => name, type: () => kind, getHidden: () => hidden, isMultiple: () => multi };
  });
  const getByName = (name: string) => (lookups.push(name), natives.find((field) => field.getName() === name) ?? null);
  const live = { id: "c1", name: "notes", type: "base", fields: Object.assign(natives, { getByName }) };
  const getter = (method: string) => (name: string) => (calls.push([method, name]), FIELDS[name]?.value);
  const record = {
    collection: () => live,
    ...Object.fromEntries(["get", "getString", "getFloat", "getBool", "getStringSlice"].map((method) => [method, getter(method)])),
    expandedOne: (): unknown => record,
  } as unknown as JsvmWritableRecord;
  const list = () => Array.from({ length: count }, () => record);
  const app = { findRecordsByFilter: list, expandRecords: () => ({}), findRecordById: () => record, findRecordsByIds: list } as unknown as JsvmApp;
  return { calls, lookups, record, records: createRecords(app) };
}

const NOTES = dynamicCollection("notes", "base", Object.keys(FIELDS));
const fieldOf = (name: string) => NOTES[name] as NonNullable<(typeof NOTES)[string]>;
const fieldsOf = (names: readonly string[]) => names.map(fieldOf);
const LINKS = collection("links", "base", { id: f.text({ required: true }), note: f.relation<{ id: string }, "notes">("notes") });

describe("dynamicCollection() in hooks", () => {
  it("gives selected, expanded and single fields the values of a whole read", () => {
    const { record, records } = stub();
    const { collectionId, collectionName, code, ...whole } = records.from(NOTES).fetchFirst() as Record<string, unknown>;
    expect([collectionId, collectionName, code]).toEqual(["c1", "notes", "hidden value"]);
    expect(whole).toMatchObject({ digits: "123", truth: "true", nothing: "null", empty: "", words: "hello", meta: { n: 1 }, unset: null, place: POINT });
    const fields = fieldsOf(VISIBLE);
    expect(records.select(...fields).from(NOTES).fetchFirst()).toEqual(whole);
    expect(records.select(...fields).findById(NOTES, "n1")).toEqual(whole);
    expect(records.select(...fields).findByIds(NOTES, ["n1"])).toEqual([whole]);
    const link = records.select(LINKS.id).from(LINKS).expand(LINKS.note, { select: fields as never }).fetchFirst() as { expand?: { note?: unknown } } | null;
    expect(link?.expand?.note).toEqual(whole);
    expect(Object.fromEntries(VISIBLE.map((name) => [name, getField(record, fieldOf(name))]))).toEqual(whole);
  });

  it("looks a field up once per query and step, not per record, in the order of the select", () => {
    const { calls, lookups, record, records } = stub(3);
    const whole = records.from(NOTES).fetchAll().map(({ digits, marks }) => ({ digits, marks }));
    const select = fieldsOf(["marks", "digits"]);
    const lookedUp = <T>(read: () => T): { lookups: string[]; getters: string[][]; result: T } => {
      lookups.length = calls.length = 0;
      const result = read();
      return { lookups: [...lookups], getters: [...calls], result };
    };
    const getters = [["getStringSlice", "marks"], ["getString", "digits"]];
    const once = { lookups: ["marks", "digits"], getters: [...getters, ...getters, ...getters], result: whole };
    expect(whole).toHaveLength(3);
    expect(lookedUp(() => records.select(...select).from(NOTES).fetchAll())).toEqual(once);
    expect(lookedUp(() => records.select(...select).findByIds(NOTES, ["n1", "n2", "n3"]))).toEqual(once);
    // The next query asks again: the live collection may have changed.
    const query = records.select(...select).from(NOTES);
    expect([lookedUp(() => query.fetchAll()).lookups, lookedUp(() => query.fetchAll()).lookups]).toEqual([once.lookups, once.lookups]);
    // Two steps with one field name are two lookups; the third one asks whether the relation is a list.
    const linked = lookedUp(() => records.select(fieldOf("digits")).from(NOTES).expand(LINKS.note as never, { select: [fieldOf("digits")] } as never).fetchAll());
    expect(linked.lookups).toEqual(["digits", "note", "digits"]);
    expect(linked.getters).toHaveLength(6);
    expect([getField(record, fieldOf("digits")), getField(record, fieldOf("digits"))]).toEqual(["123", "123"]);
    expect(lookups.slice(-2)).toEqual(["digits", "digits"]);
  });

  it("looks a field up once per read and calls one getter", () => {
    const { calls, lookups, record, records } = stub();
    getField(record, fieldOf("score"));
    records.select(...fieldsOf(["id", "digits", "marks"])).findById(NOTES, "n1");
    expect(lookups).toEqual(["score", "digits", "marks"]);
    expect(calls).toEqual([["getFloat", "score"], ["getString", "id"], ["getString", "digits"], ["getStringSlice", "marks"]]);
  });

  it("refuses hidden, password and missing fields before their getter", () => {
    const { calls, record, records } = stub();
    const ANY = dynamicCollection("notes", "base", [...Object.keys(FIELDS), "gone"] as string[]);
    const messages = { secret: "secret is a hidden field of notes", password: "password is a password", code: "code is a password", tokenKey: "tokenKey is a hidden field", gone: "notes has no field gone" };
    for (const [name, message] of Object.entries(messages)) {
      const field = ANY[name] as (typeof ANY)[string];
      const reads = [
        () => getField(record, field),
        () => records.select(field).from(ANY).fetchFirst(),
        () => records.select(field).findById(ANY, "n1"),
        () => records.select(field).findByIds(ANY, ["n1"]),
        () => records.select(LINKS.id).from(LINKS).expand(LINKS.note, { select: [field] as never }).fetchFirst(),
      ];
      for (const read of reads) {
        expect(read, name).toThrow(PbQueryError);
        expect(read, name).toThrow(message);
        expect(read, name).not.toThrow("hidden value");
      }
    }
    expect(calls).toEqual([]);
  });

  it("leaves the native calls of declared collections as they are", () => {
    const DECLARED = collection("notes", "base", { id: f.text({ required: true }), digits: f.text(), score: f.number(), meta: f.json(), secret: f.text({ hidden: true }) });
    const { calls, lookups, record, records } = stub();
    expect(records.select(DECLARED.digits, DECLARED.score, DECLARED.meta, DECLARED.secret).from(DECLARED).fetchFirst()).toEqual({ digits: "123", score: 7, meta: { n: 1 }, secret: "hidden value" });
    expect(getField(record, DECLARED.secret)).toBe("hidden value");
    expect(calls).toEqual([["getString", "digits"], ["getFloat", "score"], ["getString", "meta"], ["getString", "secret"], ["getString", "secret"]]);
    expect(lookups).toEqual([]);
  });
});
