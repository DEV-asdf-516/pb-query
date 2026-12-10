import { describe, expect, expectTypeOf, it } from "vitest";
import { alias, collection, f, type FieldInfoOf } from "../src/index.js";
import { select } from "../src/sql.js";

const declare = () =>
  collection("gadgets", "base", {
    id: f.text({ required: true }),
    label: f.text({ required: true }),
    weight: f.number(),
    tags: f.select(["x", "y"], { multi: true }),
  });

describe("field identity across declarations", () => {
  it("gives each declaration its own frozen field objects and returns the same object on repeated access", () => {
    const first = declare();
    const second = declare();
    expect(first.label).toBe(first.label);
    expect(first.label).not.toBe(second.label);
    expect(first.label.node).not.toBe(second.label.node);
    expect(Object.isFrozen(first.label)).toBe(true);
    expect(Object.isFrozen(first.label.node)).toBe(true);
    expect(Object.keys(first.weight)).toEqual(Object.keys(second.weight));
  });

  it("binds every member to the field it was read from", () => {
    const first = declare();
    const other = alias(first, "g2");
    expect(other.label.node).toMatchObject({ table: "gadgets", alias: "g2", name: "label" });
    expect(first.label.node).toMatchObject({ table: "gadgets", alias: "gadgets", name: "label" });
    expect(select(other.label.as("l"), first.weight).from(first).innerJoin(other).on(other.id.eq(first.id)).where(other.weight.gt(2)).orderBy(first.label.asc()).compile()).toEqual({
      sql: "SELECT [[g2.label]] AS [[l]], [[gadgets.weight]] AS [[weight]] FROM {{gadgets}} INNER JOIN {{gadgets}} [[g2]] ON [[g2.id]] = [[gadgets.id]] WHERE [[g2.weight]] > {:p0} ORDER BY [[gadgets.label]] ASC",
      params: { p0: 2 },
    });
    expect(first.tags.any().eq("x").node).toMatchObject({ kind: "element", field: first.tags.node });
  });

  it("keeps literal table and field names in the types", () => {
    const first = declare();
    const other = alias(first, "g2");
    expect(other.weight.node.alias).toBe("g2");
    expectTypeOf<FieldInfoOf<typeof first.label>["name"]>().toEqualTypeOf<"label">();
    expectTypeOf<FieldInfoOf<typeof first.label>["table"]>().toEqualTypeOf<"gadgets">();
    expectTypeOf<FieldInfoOf<typeof other.weight>["table"]>().toEqualTypeOf<"g2">();
  });
});
