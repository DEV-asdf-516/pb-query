import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Row = Record<string, unknown>;
type Outcome = { rows: unknown } | { error: string };
type State = { items: { id: number; team: string; score: number }[]; totals: { k: string; n: number }[] };
type Side = { outcome: Outcome; state: State };
type Pair = { pbq: Side; hand: Side };

/** RETURNING gives rows in no guaranteed order, so both sides compare as sets, sorted by the key column. */
const sorted = (side: Side, key: string): Side => {
  const rows = (side.outcome as { rows: Row[] }).rows;
  return { ...side, outcome: { rows: [...rows].sort((a, b) => String(a[key]).localeCompare(String(b[key]))) } };
};

/** Asserts the DSL statement gave the same rows and left the same state as the hand-written one; returns the DSL side. */
function same(pair: Pair, key?: string): Side {
  expect(pair.pbq.outcome).not.toHaveProperty("error");
  expect(pair.hand.outcome).not.toHaveProperty("error");
  const [pbq, hand] = key === undefined ? [pair.pbq, pair.hand] : [sorted(pair.pbq, key), sorted(pair.hand, key)];
  expect(pbq).toEqual(hand);
  return pbq;
}

describe("combined SQL features against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async <T>(name: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-combinations/${name}/-`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-combinations-hooks-"));
    await bundleHooks(join(hooksSource, "sql-combinations.ts"), "esbuild", join(bundleDir, "sql-combinations.js"));
    await copyFile(join(hooksSource, "sql-combinations-routes.pb.js"), join(bundleDir, "sql-combinations-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    expect(await route<{ n: number }>("setup")).toEqual({ n: 7 });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("runs CTE + JOIN + window + compound with ORDER BY and LIMIT like the hand-written query", async () => {
    const cases = await route<Record<string, Pair>>("combinations");
    expect(same(cases.cteJoinWindowCompound as Pair).outcome).toEqual({
      rows: [
        { label: "Alpha", score: 5, rn: 2 },
        { label: "Alpha", score: 9, rn: 1 },
        { label: "Beta", score: 2, rn: 3 },
        { label: "Beta", score: 7, rn: 1 },
        { label: "Beta", score: 7, rn: 2 },
        { label: "Zeta", score: 0, rn: 0 },
      ],
    });
  });

  it("runs DML + subquery + RETURNING and CTE + INSERT SELECT + UPSERT + RETURNING with the same rows and state", async () => {
    const cases = await route<Record<string, Pair>>("combinations");
    const updated = same(cases.updateSubqueryReturning as Pair, "id");
    expect(updated.outcome).toEqual({ rows: [{ id: 3, score: 8 }, { id: 4, score: 8 }, { id: 5, score: 3 }] });
    expect(updated.state.items.filter((row) => row.team === "a").map((row) => row.score)).toEqual([5, 9, 1]);

    const deleted = same(cases.deleteExistsReturning as Pair, "id");
    expect(deleted.outcome).toEqual({ rows: [{ id: 7, team: "c" }] });
    expect(deleted.state.items.map((row) => row.id)).toEqual([1, 2, 3, 4, 5, 6]);

    const upserted = same(cases.cteUpsertReturning as Pair, "k");
    expect(upserted.outcome).toEqual({ rows: [{ k: "a", n: 3 }, { k: "b", n: 3 }, { k: "c", n: 1 }] });
    expect(upserted.state.totals).toEqual([{ k: "a", n: 3 }, { k: "b", n: 3 }, { k: "c", n: 1 }]);
  });

  it("creates a view with a join and a window through createSchemaSql and reads it like its SELECT written by hand", async () => {
    const result = await route<{ created: Outcome; view: { pbq: Outcome; hand: Outcome }; stored: { type: string; name: string }[] }>("ddl");
    expect(result.created).not.toHaveProperty("error");
    expect(result.stored).toEqual([{ type: "view", name: "cmb_ranked" }]);
    expect(result.view.pbq).toEqual(result.view.hand);
    expect(result.view.pbq).toEqual({
      rows: [
        { id: 1, label: "Alpha", rn: 2 },
        { id: 2, label: "Alpha", rn: 1 },
        { id: 3, label: "Beta", rn: 1 },
        { id: 4, label: "Beta", rn: 2 },
      ],
    });
  });
});
