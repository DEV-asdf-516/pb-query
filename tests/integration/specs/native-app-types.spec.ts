import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPocketBase } from "../support/server.js";

const usage = fileURLToPath(new URL("../native-types/usage.ts", import.meta.url));

describe("hook code typed with the types.d.ts of the running PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let typesFile: string;

  beforeAll(async () => {
    server = await startPocketBase();
    typesFile = join(server.dataDir, "pb_data", "types.d.ts");
    await vi.waitFor(() => expect(existsSync(typesFile)).toBe(true), { timeout: 30_000 });
  });

  afterAll(async () => {
    await server?.stop();
  });

  it.each([true, false])("passes core.App and core.Record to every adapter without a cast, strict: %s", (strict) => {
    const program = ts.createProgram([typesFile, usage], {
      noEmit: true,
      strict,
      noUncheckedIndexedAccess: true,
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts"],
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
      types: [],
    });
    const files = program.getSourceFiles().map(({ fileName }) => fileName);
    expect(files).toContain(typesFile);
    expect(files.some((name) => name.endsWith("/pb-query/dist/jsvm.d.ts"))).toBe(true);
    const diagnostics = ts.getPreEmitDiagnostics(program).map(({ file, start, messageText }) => {
      const line = file === undefined || start === undefined ? 0 : file.getLineAndCharacterOfPosition(start).line + 1;
      return `${file?.fileName ?? ""}:${line} ${ts.flattenDiagnosticMessageText(messageText, "\n")}`;
    });
    expect(diagnostics).toEqual([]);
  });
});
