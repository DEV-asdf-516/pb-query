import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

interface DateRow {
  label: string;
  when: string;
  whenMs: number | null;
  created: string;
  createdMs: number | null;
}

/** The ISO form of PocketBase datetime text, for Date.parse. */
const iso = (text: string) => text.replace(" ", "T");

describe("D8/R9: dateToMs and nameOf in the JSVM on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  const created: Record<string, string> = {};

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-public-helpers-hooks-"));
    await bundleHooks(join(hooksSource, "public-helpers.ts"), "esbuild", join(bundleDir, "public-helpers.js"));
    await copyFile(join(hooksSource, "public-helpers-routes.pb.js"), join(bundleDir, "public-helpers-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "ph_events",
      type: "base",
      fields: [
        { name: "label", type: "text", required: true },
        { name: "when", type: "date" },
        { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      ],
    });
    for (const [label, when] of [
      ["a-ms", "2026-01-02 03:04:05.678Z"],
      ["b-whole", "2026-01-02 03:04:05Z"],
      ["c-unset", ""],
    ] as const) {
      const record = await superuser.collection("ph_events").create({ label, when });
      created[label] = record.created as string;
    }
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("converts stored date and autodate text read through SQL to the records' UTC instants", async () => {
    const response = await fetch(`${server.url}/api/pb-query-test/public-helpers/dates`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { table: string; rows: DateRow[]; error?: string };
    expect(body.error).toBeUndefined();
    expect(body.table).toBe("ph_events");
    expect(body.rows.map((row) => [row.label, row.whenMs])).toEqual([
      ["a-ms", Date.parse("2026-01-02T03:04:05.678Z")],
      ["b-whole", Date.parse("2026-01-02T03:04:05Z")],
      ["c-unset", null],
    ]);
    expect(body.rows.find((row) => row.label === "c-unset")?.when).toBe("");
    for (const row of body.rows) {
      expect(row.created).toBe(created[row.label]);
      expect(row.createdMs).toBe(Date.parse(iso(row.created)));
      if (row.when !== "") expect(row.whenMs).toBe(Date.parse(iso(row.when)));
    }
  });
});
