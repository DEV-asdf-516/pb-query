import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUNDLE_SETTINGS, perfRoot, repoRoot, startScale, type Server } from "../src/harness.js";

const ROUTE = `routerAdd("POST", "/api/scanpaths/{action}", (e) => {
  const bundle = require(\`\${__hooks}/scanpaths/bundle.js\`);
  return e.json(200, bundle.handle(e.app, $dbx, e.request.pathValue("action")));
});
`;

async function call<T>(server: Server, action: string): Promise<T> {
  const response = await fetch(`${server.url}/api/scanpaths/${action}`, { method: "POST" });
  const json = (await response.json()) as { status: string; message?: string; result: T };
  if (json.status !== "ok") throw new Error(`${action} failed: ${json.message ?? JSON.stringify(json)}`);
  return json.result;
}

interface PathResult {
  createDbx: unknown[];
  newQuery: unknown[];
  builder: unknown[];
  params: Record<string, unknown>;
}

describe("dbx select execution paths and scan models in the PocketBase 0.40.6 JSVM", () => {
  let server: Server;

  beforeAll(async () => {
    const hooksDir = join(perfRoot, ".build", "scan-paths-hooks");
    await mkdir(join(hooksDir, "scanpaths"), { recursive: true });
    await writeFile(join(hooksDir, "scan_paths.pb.js"), ROUTE);
    const src = join(repoRoot, "packages", "pb-query", "src");
    await build({
      ...BUNDLE_SETTINGS,
      entryPoints: [join(perfRoot, "hooks", "scan-paths.ts")],
      outfile: join(hooksDir, "scanpaths", "bundle.js"),
      logLevel: "warning",
      plugins: [
        {
          name: "pb-query-worktree",
          setup(builder) {
            builder.onResolve({ filter: /^pb-query(\/[a-z]+)?$/ }, (args) => ({ path: join(src, `${args.path.split("/")[1] ?? "index"}.ts`) }));
          },
        },
      ],
    });
    server = await startScale("small", hooksDir, false);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it.each(["where", "on", "having"])("returns the same rows for sql fragments in %s through createDbx, newQuery and the $dbx.exp builder", async (clause) => {
    const result = (await call<Record<string, PathResult>>(server, "paths"))[clause] as PathResult;
    expect(result.createDbx.length).toBeGreaterThan(0);
    expect(result.newQuery).toStrictEqual(result.createDbx);
    expect(result.builder).toStrictEqual(result.createDbx);
    expect(Object.keys(result.params).length).toBeGreaterThan(0);
  });

  // PERF3 (2) gate: a DynamicModel template keeps no scanned state, but a reused arrayOf result keeps the earlier rows.
  it("never writes scanned values into the DynamicModel template, and appends to an arrayOf result that is scanned again", async () => {
    const state = await call<Record<string, unknown>>(server, "model-state");
    expect(state).toStrictEqual({
      templateAfterScans: { id: "", n: null },
      firstIds: ["i00000000000001", "i00000000000002"],
      secondIds: ["i00000000000006", "i00000000000007", "i00000000000008"],
      secondN: null,
      firstAfterSecond: ["i00000000000001", "i00000000000002"],
      firstAfterRefill: ["i00000000000001", "i00000000000002", "i00000000000010"],
    });
  });
});
