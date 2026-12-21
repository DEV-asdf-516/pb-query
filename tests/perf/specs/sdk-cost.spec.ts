import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_IDS } from "../src/fixtures.js";
import { perfRoot } from "../src/harness.js";
import { loadPacked, sdkCases, stubClient, type ClientCall, type SdkCase, type SdkCostReport } from "../src/sdk-cost.js";

const execFileAsync = promisify(execFile);
const program = (...args: string[]) => execFileAsync(process.execPath, ["--import", "./src/register-ts.mjs", join(perfRoot, "src", "sdk-cost.ts"), ...args], { cwd: perfRoot });

/** Runs one side of a case once and returns the client calls it made and what it settled to. */
async function observed(side: (pb: ReturnType<typeof stubClient>) => () => unknown) {
  const calls: ClientCall[] = [];
  const operation = side(stubClient(calls));
  expect(calls).toEqual([]);
  const returned = operation();
  return { calls, isPromise: returned instanceof Promise, settled: await returned };
}

describe("SDK adapter-cost cases (Node, stub client, no timing)", () => {
  let cases: SdkCase[];
  let version: string;

  beforeAll(async () => {
    const packed = await loadPacked();
    cases = sdkCases(packed.api);
    version = packed.version;
  });

  it("cover every factory of pb-query/sdk and are no fixtures of the JSVM harness", () => {
    expect([...new Set(cases.map(({ factory }) => factory))].sort()).toEqual(["createAuth", "createBatch", "createCollections", "createFiles", "createRealtime", "createRecords"]);
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => FIXTURE_IDS.includes(id))).toEqual([]);
  });

  it("make the same client calls with equal arguments and settle to equal results on both sides", async () => {
    for (const { id, sync, dsl, direct } of cases) {
      const [ours, native] = [await observed(dsl), await observed(direct)];
      const requests = native.calls.filter(([method]) => !["filter", "collection", "createBatch", "batch.collection"].includes(method));
      expect(requests.length, id).toBeGreaterThan(0);
      expect(ours.calls, id).toStrictEqual(native.calls);
      expect(ours.settled, id).toEqual(native.settled);
      expect([ours.isPromise, native.isPromise], id).toEqual([sync !== true, sync !== true]);
    }
  });

  it("writes the raw trials, percentiles, versions and hashes of a run", async () => {
    const out = join(perfRoot, ".build", "sdk-cost", "spec.json");
    await program("--name", "spec", "--trials", "5", "--samples", "3", "--sample-ms", "0.05", "--warmup-ms", "1", "--out", out);
    const report = JSON.parse(await readFile(out, "utf8")) as SdkCostReport;
    expect(report).toMatchObject({ schemaVersion: 1, kind: "sdk-cost", name: "spec", protocol: { trials: 5, samplesPerTrial: 3, sampleTargetMs: 0.05, warmupMs: 1 } });
    const { environment } = report;
    expect(environment).toMatchObject({ pbQuery: version, node: process.version, v8: process.versions.v8, treeDirty: expect.any(Boolean) });
    for (const hash of [environment.treeCommit, environment.treeHash]) expect(hash).toMatch(/^[0-9a-f]{40}$/);
    for (const hash of [environment.sourceSha256, environment.packageSha256, environment.programSha256]) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.cases.map(({ id }) => id)).toEqual(cases.map(({ id }) => id));
    for (const { id, batch, trials, dsl, direct, overhead } of report.cases) {
      expect(batch, id).toBeGreaterThan(0);
      expect(trials.map(({ first }) => first), id).toEqual(["dsl", "direct", "dsl", "direct", "dsl"]);
      for (const side of trials.flatMap((trial) => [trial.dsl, trial.direct])) {
        expect(side.elapsedMs, id).toHaveLength(3);
        expect([...side.elapsedMs, side.p50Us, side.p95Us].every(Number.isFinite), id).toBe(true);
      }
      expect([dsl, direct, overhead].flatMap(({ p50Us, p95Us }) => [p50Us, p95Us]).every(Number.isFinite), id).toBe(true);
    }
  });

  it("refuses a run of fewer than five paired trials", async () => {
    await expect(program("--name", "spec", "--trials", "4")).rejects.toThrow("--trials must be at least 5");
  });
});
