import { parseArgs } from "node:util";
import { ensurePocketBase } from "./pocketbase-bin.js";
import { PROBED_PLATFORMS, runSqliteProbe, runtimeRecordPath, writeRuntimeRecord, type ProbedPlatform } from "./sqlite-probe.js";

const { values } = parseArgs({ options: { platform: { type: "string" } } });
const platform = values.platform;
if (platform === undefined || !(PROBED_PLATFORMS as readonly string[]).includes(platform)) {
  console.error(`Usage: npm run probe:sqlite -w tests/integration -- --platform <${PROBED_PLATFORMS.join("|")}>`);
  process.exit(2);
}

const binPath = await ensurePocketBase({ platform: platform as ProbedPlatform });
const record = await runSqliteProbe(platform as ProbedPlatform, binPath);
await writeRuntimeRecord(record);
const failed = Object.values(record.probes).filter((outcome) => !outcome.ok).length;
console.info(
  `${runtimeRecordPath(record.platform)}: SQLite ${record.sqliteVersion}, binary sha256 ${record.binarySha256}, ` +
    `${Object.keys(record.probes).length} probes (${failed} failed on their access path)`,
);
