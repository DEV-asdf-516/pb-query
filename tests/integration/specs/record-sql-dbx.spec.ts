import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

describe("API-01: createRecordSql(app) and createRecordSql(app, $dbx) on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  /** Runs a case and returns its body and the --dev logged statements that touch rsd_items. */
  const route = async <T>(name: string): Promise<{ body: T; statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/record-sql-dbx/${name}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const statements = server
      .output()
      .slice(start)
      .split("\n")
      .map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "")
      .filter((sql) => /rsd_items/.test(sql));
    return { body, statements };
  };
  /** Runs a case in both call forms and checks they return the same body through the same statements. */
  const both = async <T>(kind: string) => {
    const omitted = await route<T>(`${kind}~omitted`);
    const passed = await route<T>(`${kind}~passed`);
    expect(omitted.statements.map((sql) => sql.split(" ")[0])).toEqual(passed.statements.map((sql) => sql.split(" ")[0]));
    return { omitted, passed };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-record-sql-dbx-hooks-"));
    await bundleHooks(join(hooksSource, "record-sql-dbx.ts"), "esbuild", join(bundleDir, "record-sql-dbx.js"));
    await copyFile(join(hooksSource, "record-sql-dbx-routes.pb.js"), join(bundleDir, "record-sql-dbx-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "rsd_items",
      type: "base",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "score", type: "number" },
        { name: "secret", type: "text", hidden: true },
      ],
    });
    const rows: [string, number][] = [["a", 1], ["b", 2], ["c", 3], ["d", 4], ["e", 5], ["resave-omitted", 0], ["resave-passed", 0]];
    for (const [title, score] of rows) await superuser.collection("rsd_items").create({ title, score, secret: `secret ${title}` });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("returns the same natively serialized Records, without hidden fields, through one statement each", async () => {
    const { omitted, passed } = await both<Record<string, unknown>[]>("read");
    expect(omitted.body).toEqual(passed.body);
    expect(omitted.body.map((record) => record.title)).toEqual(["d", "c"]);
    expect(omitted.body.every((record) => !("secret" in record))).toBe(true);
    expect(omitted.statements.filter((sql) => sql.startsWith("SELECT"))).toHaveLength(1);
  });

  it("loads the same Records with their hidden fields", async () => {
    const { omitted, passed } = await both<{ id: string; secret: string }[]>("fields");
    expect(omitted.body).toEqual(passed.body);
    expect(omitted.body.find((record) => record.secret === "secret a")).toBeDefined();
  });

  it("re-saves a loaded Record with its other fields kept", async () => {
    const { omitted, passed } = await both<{ title: string; score: number; secret: string }>("resave");
    expect(omitted.body).toMatchObject({ title: "resave-omitted", score: 50, secret: "secret resave-omitted" });
    expect(passed.body).toMatchObject({ title: "resave-passed", score: 50, secret: "secret resave-passed" });
  });

  it("reads through txApp inside a transaction", async () => {
    const { omitted, passed } = await both<{ inside: number; after: number }>("tx");
    expect(omitted.body).toEqual({ inside: 1, after: 0 });
    expect(passed.body).toEqual(omitted.body);
  });

  it("throws the same errors", async () => {
    const { omitted, passed } = await both<Record<string, { name: string }>>("errors");
    expect(omitted.body).toEqual(passed.body);
    expect(omitted.body.none?.name).toBe("NoRowsError");
    expect(omitted.body.many?.name).toBe("TooManyRowsError");
  });
});
