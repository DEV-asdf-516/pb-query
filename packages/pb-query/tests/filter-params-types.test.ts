import { describe, expectTypeOf, it } from "vitest";
import { filter, type CompiledFilter, type CompiledRecordQuery, type FilterParams } from "../src/filter.js";
import type { CompiledSql } from "../src/sql.js";
import { POSTS } from "./record-fixture.js";

type PlainParams = Record<string, string | number | boolean>;

describe("Record filter parameter types", () => {
  it("hold strings, numbers and booleans only [api:filter.parameter]", () => {
    expectTypeOf<FilterParams>().toEqualTypeOf<PlainParams>();
    expectTypeOf<CompiledFilter["params"]>().toEqualTypeOf<PlainParams>();
    expectTypeOf<CompiledRecordQuery["params"]>().toEqualTypeOf<PlainParams>();
    const check = (bytes: Uint8Array, compiled: CompiledFilter, sql: CompiledSql) => {
      const params: PlainParams = compiled.params;
      void params;
      // @ts-expect-error: SQL parameters may hold a BLOB
      const blobs: PlainParams = sql.params;
      void blobs;
      // @ts-expect-error: a BLOB is no filter parameter
      const blob: FilterParams = { p0: bytes };
      void blob;
      // @ts-expect-error: null is no filter parameter
      const none: FilterParams = { p0: null };
      void none;
      // @ts-expect-error: a BLOB is no filter value
      POSTS.title.eq(bytes);
      // @ts-expect-error: a BLOB is no list value
      POSTS.title.in([bytes]);
      // @ts-expect-error: filter`...` interpolates no BLOB
      void filter`title = ${bytes}`;
    };
    void check;
  });
});
