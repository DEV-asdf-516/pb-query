import { describe, expect, it } from "vitest";
import { PbQueryError } from "../src/index.js";
import { path, via } from "../src/filter.js";
import { createDbx, createRecordSql, type JsvmApp, type JsvmDbx, type JsvmRecordQuery, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";
import { collate, fn, glob, match, select, sql, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

/** The DynamicModel shapes a dbx run scans its rows into. */
function scanShapes(run: (db: ReturnType<typeof createDbx>) => unknown): Model[] {
  const shapes: Model[] = [];
  const builder: unknown = new Proxy({}, { get: () => () => builder });
  const app = {
    db: () => ({ select: () => builder, newQuery: () => builder }),
  } as unknown as JsvmApp;
  const db = createDbx(app, {
    helpers: {
      DynamicModel: function (this: Model, shape: Model) {
        shapes.push(shape);
      } as never,
      arrayOf: () => [] as Model[],
      nullString: () => ({ null: "string" }),
      nullInt: () => ({ null: "int" }),
      nullFloat: () => ({ null: "float" }),
      nullBool: () => ({ null: "bool" }),
    },
  });
  run(db);
  return shapes;
}

const nickname = path(POSTS.author, MEMBERS.nickname) as unknown as typeof POSTS.title;
const backRelation = via(POSTS.author) as unknown as typeof POSTS.title;
const pathError = /author\.nickname is a path\(\) or via\(\) field: a Record API filter name, not an SQL column/;

describe("path() and via() fields in SQL", () => {
  it.each([
    ["collate", () => select(POSTS.id).from(POSTS).where(collate(nickname, "NOCASE").eq("Ann"))],
    ["unaryPlus", () => select(POSTS.id).from(POSTS).where(unaryPlus(nickname).eq("Ann"))],
    ["glob", () => select(POSTS.id).from(POSTS).where(glob(nickname, "Ann*"))],
    ["glob pattern", () => select(POSTS.id).from(POSTS).where(glob(POSTS.title, nickname))],
    ["fn", () => select(POSTS.id).from(POSTS).where(fn.lower(nickname).eq("ann"))],
    ["field comparison", () => select(POSTS.id).from(POSTS).where(POSTS.title.eq(nickname))],
    ["sort", () => select(POSTS.id).from(POSTS).orderBy(nickname.asc())],
    ["sql``", () => select(POSTS.id).from(POSTS).where(sql`${nickname} = 'Ann'`)],
  ] as const)("throw PbQueryError when a %s operand compiles", (_kind, build: () => { compile(): unknown }) => {
    expect(() => build().compile()).toThrow(PbQueryError);
    expect(() => build().compile()).toThrow(pathError);
  });

  it("throw for a back-relation", () => {
    expect(() => select(POSTS.id).from(POSTS).where(fn.lower(backRelation).eq("a")).compile()).toThrow(/posts_via_author is a path\(\) or via\(\) field/);
  });

  it("throw from match() before a condition is built", () => {
    expect(() => match(nickname, "Ann")).toThrow(new PbQueryError(`match(): author.nickname is a path() or via() field: a Record API filter name, not an SQL column`));
  });

  it("throw from createRecordSql orderBy()", () => {
    const native: JsvmRecordQuery = { andWhere: () => native, orderBy: () => native, limit: () => native, offset: () => native, all: () => undefined };
    const dbx: JsvmDbx = { exp: (sql, params) => ({ sql, params }) };
    const helpers = { Record: function () {} as unknown as RecordConstructor, arrayOf: () => [] as unknown as JsvmWritableRecord[] };
    const records = createRecordSql({ recordQuery: () => native }, dbx, { helpers }).from(POSTS);
    expect(() => records.orderBy(nickname.asc() as never)).toThrow(pathError);
  });
});

describe("sql`...` scan through collate() and unaryPlus()", () => {
  it("scans the wrapped raw expression with the raw expression's slot", () => {
    const shapes = scanShapes((db) => {
      db.select(sql<string>`'a'`.as("c0"), sql.int`1`.as("c1"), sql.real`1.5`.as("c2"), sql.bool`1`.as("c3")).from(POSTS).fetch();
      db.select(
        collate(sql<string>`'a'`, "NOCASE").as("c0"),
        unaryPlus(sql.int`1`).as("c1"),
        unaryPlus(sql.real`1.5`).as("c2"),
        collate(unaryPlus(sql.bool`1`), "BINARY").as("c3"),
      )
        .from(POSTS)
        .fetch();
    });
    expect(shapes).toHaveLength(2);
    expect(shapes[1]).toEqual(shapes[0]);
    expect(shapes[0]).toEqual({ c0: { null: "string" }, c1: { null: "int" }, c2: { null: "float" }, c3: { null: "bool" } });
  });
});
