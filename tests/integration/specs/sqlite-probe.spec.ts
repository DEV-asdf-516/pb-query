import { describe, expect, it } from "vitest";
import { ensurePocketBase } from "../support/pocketbase-bin.js";
import { probeComparison, readRuntimeRecord, runSqliteProbe } from "../support/sqlite-probe.js";

const gate = probeComparison({ platform: process.platform, arch: process.arch }, process.env.POCKETBASE_BIN);

describe("CAP-01 SQLite probe of the official PocketBase 0.40.6 binary", () => {
  it.skipIf(!gate.compare)(
    `matches the committed runtime record of the host binary (${gate.compare ? gate.platform : `skipped: ${gate.reason}`})`,
    async () => {
      if (!gate.compare) return;
      const record = await runSqliteProbe(gate.platform, await ensurePocketBase());
      expect(record).toEqual(await readRuntimeRecord(gate.platform));
    },
  );

  it("keeps the committed darwin_arm64 record of SQLite 3.53.4 with its REGEXP and transaction-control outcomes", async () => {
    const record = await readRuntimeRecord("darwin_arm64");
    expect(record.sqliteVersion).toBe("3.53.4");
    expect(record.compileOptions).toContain("ENABLE_FTS5");
    expect(record.probes["syntax.expr.regexp"]).toMatchObject({ path: "newQuery", ok: false });
    expect(record.probes["syntax.expr.regexp"]).toHaveProperty("error", expect.stringContaining("no such function: REGEXP"));
    expect(record.probes["syntax.begin-stmt.begin"]).toEqual({
      path: "newQuery",
      ok: false,
      error: expect.stringContaining("cannot start a transaction within a transaction"),
      transaction: { ok: true },
    });
    for (const id of ["syntax.commit-stmt.commit", "syntax.rollback-stmt.rollback"]) {
      expect(record.probes[id]).toEqual({
        path: "newQuery",
        ok: true,
        transaction: { ok: false, error: expect.stringContaining("cannot commit - no transaction is active") },
      });
    }
  });

  it("keeps a separate darwin_amd64 record from its own binary", async () => {
    const [arm64, amd64] = await Promise.all([readRuntimeRecord("darwin_arm64"), readRuntimeRecord("darwin_amd64")]);
    expect(amd64.platform).toBe("darwin_amd64");
    expect(amd64.binarySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(amd64.binarySha256).not.toBe(arm64.binarySha256);
  });
});

describe("probeComparison", () => {
  it.each([
    ["darwin", "arm64", "darwin_arm64"],
    ["darwin", "x64", "darwin_amd64"],
  ] as const)("compares %s/%s against the %s record", (platform, arch, expected) => {
    expect(probeComparison({ platform, arch }, undefined)).toEqual({ compare: true, platform: expected });
  });

  it.each([
    ["linux", "x64", "linux_amd64 has no runtime record: linux runtimes have no execution evidence"],
    ["linux", "arm64", "linux_arm64 has no runtime record: linux runtimes have no execution evidence"],
  ] as const)("skips %s/%s with a named reason", (platform, arch, reason) => {
    expect(probeComparison({ platform, arch }, undefined)).toEqual({ compare: false, reason });
  });

  it("skips a POCKETBASE_BIN override with a named reason", () => {
    expect(probeComparison({ platform: "darwin", arch: "arm64" }, "/opt/pocketbase")).toEqual({
      compare: false,
      reason: "POCKETBASE_BIN is set (/opt/pocketbase): the executed binary is not the pinned darwin_arm64 binary",
    });
  });
});
