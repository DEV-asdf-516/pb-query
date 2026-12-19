import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows: unknown } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };
const BYTES = { bytes: [0, 255, 65] };
const EMPTY = { bytes: [] };

/** Asserts a DSL/vanilla pair is equal and returns the DSL rows. */
function same(pair: Pair): unknown {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: unknown }).rows;
}

describe("SQL literals, BLOB and CAST against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async <T>(name: string, arg = "-"): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-literals/${name}/${arg}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-literals-hooks-"));
    await bundleHooks(join(hooksSource, "sql-literals.ts"), "esbuild", join(bundleDir, "sql-literals.js"));
    await copyFile(join(hooksSource, "sql-literals-routes.pb.js"), join(bundleDir, "sql-literals-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "lit_items",
      type: "base",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "score", type: "number" },
      ],
    });
    await superuser.collection("lit_items").create({ title: "small", score: 1 });
    await superuser.collection("lit_items").create({ title: "big", score: 0 });
    expect(await route<{ n: number }>("setup")).toEqual({ n: 2 });
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("returns literal strings with doubled quotes, numbers, booleans, NULL and X'hex' bytes as the hand-written literals [cov:syntax.expr.literal] [cov:syntax.literal-value.string] [cov:syntax.literal-value.numeric] [cov:syntax.literal-value.null] [cov:syntax.literal-value.blob] [cov:syntax.numeric-literal.integer] [cov:syntax.numeric-literal.decimal]", async () => {
    const cases = await route<{ values: Pair; compare: Pair; invalidAlias: { error: string }; invalidLiteral: { error: string }; tokenLiteral: { error: string } }>("literals");
    expect(same(cases.values)).toEqual([{ s: "it's; DROP TABLE lit_items; --", n: -1.5, i: 9007199254740991, t: true, z: null, b: BYTES }]);
    expect(same(cases.compare)).toEqual([{ title: "small" }]);
    expect(cases.invalidAlias.error).toMatch(/Invalid alias/);
    expect(cases.invalidLiteral.error).toMatch(/literal\(\) takes/);
    expect(cases.tokenLiteral.error).toMatch(/dbx rewrites/);
  });

  it("round-trips a bound Uint8Array as a BLOB and returns BLOB columns as Uint8Array, NULL as null and a zero-length BLOB as an empty array [cov:syntax.expr.cast] [cov:syntax.type-name.cast]", async () => {
    const cases = await route<{ stored: { t: string; h: string }; instance: Outcome; roundTrip: Pair; nulls: Pair; derived: Pair; emptyBound: { error: string } }>("blobs");
    expect(cases.stored).toEqual({ t: "blob", h: "00FF41" });
    expect(cases.instance).toEqual({ rows: true });
    expect(same(cases.roundTrip)).toEqual([
      { id: "a", bound: BYTES, stored: BYTES, lit: BYTES },
      { id: "e", bound: BYTES, stored: EMPTY, lit: BYTES },
      { id: "w", bound: BYTES, stored: BYTES, lit: BYTES },
    ]);
    expect(same(cases.nulls)).toEqual([
      { id: "a", none: null, other: null },
      { id: "e", none: null, other: EMPTY },
      { id: "w", none: null, other: null },
    ]);
    expect(same(cases.derived)).toEqual([
      { id: "a", bytes: BYTES },
      { id: "e", bytes: EMPTY },
      { id: "w", bytes: null },
    ]);
    expect(cases.emptyBound.error).toMatch(/literal\(new Uint8Array\(0\)\)/);
  });

  it("stores cast('9007199254740993', 'INTEGER') exactly, reads it rounded as a number and exactly through cast(expr, 'TEXT')", async () => {
    const cases = await route<{ stored: { t: string; exact: boolean }; plain: Pair; text: Pair; filter: Pair }>("integers");
    expect(cases.stored).toEqual({ t: "integer", exact: true });
    expect(same(cases.plain)).toEqual([{ score: 9007199254740992 }]);
    expect(same(cases.text)).toEqual([{ score: "9007199254740993" }]);
    expect(same(cases.filter)).toEqual([{ title: "big" }]);
  });
});
