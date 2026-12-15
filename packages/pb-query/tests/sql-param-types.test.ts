import { describe, expectTypeOf, it } from "vitest";
import { and, f, not, or, table, type SharedCondition, type SqlCondition } from "../src/index.js";
import { path, recordQuery } from "../src/filter.js";
import { createDbx, createRecordSql, dbxExp, type JsvmApp, type JsvmDbx, type JsvmRecordSqlApp } from "../src/jsvm.js";
import { caseWhen, collate, exists, fn, glob, match, param, select, sql, unaryPlus, type Param } from "../src/sql.js";
import type { Bindings, SlotConflicts } from "../src/dsl/sql-expr.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp & JsvmRecordSqlApp;
declare const dbx: JsvmDbx;

const FTS = table("items_fts", { title: f.text(), ref: f.text() });
const ITEMS = table("items", { kind: f.select(["a", "b", "c"]), score: f.number(), at: f.date(), ref: f.text() });

type KindMarker = "pbq.slot kind = a" | "pbq.slot kind = b";
type TablesOf<C> = C extends SqlCondition<infer S> ? S : never;
declare function bindingsOf<C>(condition: C): Bindings<TablesOf<C>>;
declare function conflictsOf<C>(condition: C): SlotConflicts<TablesOf<C>>;

describe("param slot types", () => {
  it("carry names and value types as markers through conditions", () => {
    // Type-only: never executed.
    const check = () => {
      const query = param.text("query");
      const kind = param.oneOf("kind", ["a", "b"]);
      expectTypeOf(query).toEqualTypeOf<Param<"query", string, "pbq.slot query text">>();
      expectTypeOf(param.oneOf("n", [1, 2])).toEqualTypeOf<Param<"n", 1 | 2, "pbq.slot n # 1" | "pbq.slot n # 2">>();
      expectTypeOf(ITEMS.kind.eq(kind)).toEqualTypeOf<SqlCondition<"items" | KindMarker>>();
      expectTypeOf(ITEMS.kind.in(["c", kind])).toEqualTypeOf<SqlCondition<"items" | KindMarker>>();
      expectTypeOf(ITEMS.kind.in(["c"])).toEqualTypeOf<SharedCondition<"items">>();
      expectTypeOf(ITEMS.kind.eq("a")).toEqualTypeOf<SharedCondition<"items">>();
      expectTypeOf(match(FTS, query)).toEqualTypeOf<SqlCondition<"items_fts" | "pbq.slot query text">>();
      expectTypeOf(match(FTS, "a")).toEqualTypeOf<SqlCondition<"items_fts">>();
      expectTypeOf(glob(FTS.title, "a*")).toEqualTypeOf<SqlCondition<"items_fts">>();

      const condition = and(match(FTS, query), FTS.ref.eq(ITEMS.ref), unaryPlus(ITEMS.kind).eq(kind));
      expectTypeOf(bindingsOf(condition)).toEqualTypeOf<{ query: string; kind: "a" | "b" }>();
      expectTypeOf<Bindings<"items">>().toEqualTypeOf<Record<never, never>>();
      const mixed = or(not(ITEMS.score.between(param.int("lo"), param.number("hi"))), collate(FTS.title, "NOCASE").gte(query), ITEMS.at.lt(param.date("at")));
      expectTypeOf(bindingsOf(mixed)).toEqualTypeOf<{ lo: number; hi: number; query: string; at: string | Date }>();
      const nested = exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.nickname.eq(query)));
      expectTypeOf(bindingsOf(nested)).toEqualTypeOf<{ query: string }>();
      const inCase = caseWhen(ITEMS.kind.eq(kind), 1).else(0).eq(1);
      expectTypeOf(bindingsOf(inCase)).toEqualTypeOf<{ kind: "a" | "b" }>();
      const raw = sql`${ITEMS.kind.eq(kind)}`;
      expectTypeOf(bindingsOf(raw)).toEqualTypeOf<{ kind: "a" | "b" }>();

      expectTypeOf(conflictsOf(condition)).toEqualTypeOf<never>();
      const clash = and(ITEMS.ref.eq(param.text("x")), ITEMS.score.eq(param.int("x")));
      expectTypeOf(conflictsOf(clash)).toEqualTypeOf<"x">();
    };
    void check;
  });

  it("reject slots of another domain and slot conditions in every non-prepare consumer", () => {
    // Type-only: never executed.
    const check = () => {
      const query = param.text("query");
      const slotted = ITEMS.ref.eq(query);
      const plain = ITEMS.ref.eq("x");
      const recordSlotted = POSTS.title.eq(query);
      const recordPlain = POSTS.title.eq("x");

      ITEMS.kind.eq(param.oneOf("k", ["a"]));
      // @ts-expect-error a text slot is wider than the select values
      ITEMS.kind.eq(query);
      // @ts-expect-error a value outside the select values
      ITEMS.kind.eq(param.oneOf("k", ["z"]));
      ITEMS.score.gt(param.int("n"));
      // @ts-expect-error a text slot on a number field
      ITEMS.score.gt(query);
      collate(FTS.title, "NOCASE").eq(query);
      // @ts-expect-error a number slot on a text expression
      collate(FTS.title, "NOCASE").eq(param.int("n"));
      match(FTS, query);
      // @ts-expect-error MATCH takes a text slot
      match(FTS, param.int("n"));

      dbxExp(dbx, [ITEMS], plain, "a");
      // @ts-expect-error a slot condition needs prepareDbxExp()
      dbxExp(dbx, [ITEMS], slotted, "a");
      createDbx(app).select(ITEMS.ref).from(ITEMS).where(plain).fetch();
      // @ts-expect-error a slot condition cannot run as a select
      createDbx(app).select(ITEMS.ref).from(ITEMS).where(slotted).fetch();
      createRecordSql(app, dbx).from(POSTS).where(recordPlain);
      // @ts-expect-error a slot condition cannot run as a Record query
      createRecordSql(app, dbx).from(POSTS).where(recordSlotted);
      recordQuery().select(POSTS.id).from(POSTS).where(recordPlain);
      // @ts-expect-error slot conditions are SQL-only
      recordQuery().select(POSTS.id).from(POSTS).where(recordSlotted);
      const variable: SqlCondition<"items"> = plain;
      // @ts-expect-error the slot marker is not a table of the variable
      const slotVariable: SqlCondition<"items"> = slotted;
      void variable;
      void slotVariable;

      path(POSTS.author, MEMBERS.nickname).eq("x");
      // @ts-expect-error path() fields take no slot
      path(POSTS.author, MEMBERS.nickname).eq(query);
      fn.lower(ITEMS.ref);
      // @ts-expect-error a slot is no function argument
      fn.lower(query);
      void sql`${ITEMS.ref}`;
      // @ts-expect-error a slot is no sql`...` value
      void sql`${query}`;
    };
    void check;
  });
});
