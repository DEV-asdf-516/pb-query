// npm run candidate -w tests/perf -- <candidate-id> --targets <fixture,...>
// Applies the DEC-006 rule to results/candidates/<candidate-id>.json against the small-scale spread in results/post-d1.json.
// A flagged non-target slowdown counts only if results/candidates/<candidate-id>.rerun.json (that fixture alone, same variants) repeats it (UD-006).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { FIXTURES } from "./fixtures.js";
import { perfRoot } from "./harness.js";
import { percentile, type Cell, type Results } from "./results.js";

const { values: args, positionals } = parseArgs({ options: { targets: { type: "string" } }, allowPositionals: true });
const id = positionals[0];
if (id === undefined || args.targets === undefined) throw new Error("usage: candidate <candidate-id> --targets <fixture,...>");
const targets = args.targets.split(",");

const load = (path: string) => JSON.parse(readFileSync(join(perfRoot, "results", path), "utf8")) as Results;
const run = load(join("candidates", `${id}.json`));
const postD1 = load("post-d1.json");

const p50 = (results: Results, fixture: string, variant: string) =>
  results.cells.find((c: Cell) => c.scale === "small" && c.fixture === fixture && c.variant === variant && c.status === "ok")?.p50Ms;
const spread = (fixture: string) =>
  postD1.cells.find((c) => c.scale === "small" && c.fixture === fixture && c.variant === "worktree")?.spread?.p50RelativeRange ?? 0;
const median = (values: number[]) => percentile(values, 0.5);
const pct = (value: number) => `${(value * 100).toFixed(1)} %`;

// The noop floor (0.0001 ms) is below the timer's per-op resolution, so relative changes there are not meaningful.
const compared = FIXTURES.filter((fixture) => fixture.kind !== "floor" && p50(run, fixture.id, "worktree") !== undefined).map((fixture) => fixture.id);
const rows = compared.map((fixture) => {
  const post = p50(run, fixture, "post-d1") as number;
  const before = p50(run, fixture, "before") as number;
  const after = p50(run, fixture, "worktree") as number;
  return { fixture, post, before, after, vsPost: (post - after) / post, vsBefore: (before - after) / before, spread: spread(fixture) };
});
const targeted = rows.filter((row) => targets.includes(row.fixture));
if (targeted.length !== targets.length) throw new Error(`targets without an ok worktree cell: ${targets.filter((t) => !targeted.some((r) => r.fixture === t)).join(", ")}`);
const targetSpread = median(targeted.map((row) => row.spread));
const gainVsPost = median(targeted.map((row) => row.vsPost));
const gainVsBefore = median(targeted.map((row) => row.vsBefore));
const flagged = rows.filter((row) => -row.vsPost > row.spread);
const rerunPath = join("candidates", `${id}.rerun.json`);
const rerun = existsSync(join(perfRoot, "results", rerunPath)) ? load(rerunPath) : undefined;
const rerunSlowdown = (fixture: string) => {
  const post = rerun === undefined ? undefined : p50(rerun, fixture, "post-d1");
  const after = rerun === undefined ? undefined : p50(rerun, fixture, "worktree");
  return post === undefined || after === undefined ? undefined : (after - post) / post;
};
const unconfirmed = flagged.filter((row) => rerunSlowdown(row.fixture) === undefined);
const regressions = flagged.filter((row) => (rerunSlowdown(row.fixture) ?? 0) > row.spread);
const adopted = gainVsPost > targetSpread && gainVsBefore > targetSpread && regressions.length === 0 && unconfirmed.length === 0;

const lines = [
  `| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |`,
  `|---|---:|---:|---:|---:|---:|---:|`,
  ...targeted.map((r) => `| ${r.fixture} | ${r.post.toFixed(4)} | ${r.before.toFixed(4)} | ${r.after.toFixed(4)} | ${pct(r.vsPost)} | ${pct(r.vsBefore)} | ${pct(r.spread)} |`),
  "",
  `Targeted median gain: ${pct(gainVsPost)} vs post-D1, ${pct(gainVsBefore)} vs before; targeted median spread ${pct(targetSpread)}.`,
  `Fixtures slower than post-D1 beyond their spread: ${flagged.length === 0 ? "none" : flagged.map((r) => `${r.fixture} (${pct(-r.vsPost)} > ${pct(r.spread)})`).join(", ")}.`,
  ...(flagged.length === 0
    ? []
    : [
        `Rerun (${rerunPath}): ${flagged.map((r) => `${r.fixture} ${rerunSlowdown(r.fixture) === undefined ? "not rerun" : `${pct(rerunSlowdown(r.fixture) as number)} vs post-D1 (positive = slower)`}`).join(", ")}; reproduced regressions: ${regressions.length === 0 ? "none" : regressions.map((r) => r.fixture).join(", ")}.`,
      ]),
  unconfirmed.length === 0
    ? `Decision: ${adopted ? "adopted" : "not adopted"}.`
    : `Decision pending: rerun ${unconfirmed.map((r) => r.fixture).join(",")} with --name ${id}.rerun --candidate --fixtures <those>.`,
];
console.log(lines.join("\n"));
