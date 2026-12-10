#!/usr/bin/env node
/// <reference types="node" />
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSchemaModule, generateSchemaModule, normalizeSchema, type Diagnostic } from "./codegen.js";

const USAGE =
  "usage: pb-query <generate|check> --schema <file> --out <file> [--rename <json file>]\n       pb-query normalize --schema <export json> --out <file>";

function report(diagnostics: readonly Diagnostic[]): void {
  for (const d of diagnostics) process.stderr.write(`${d.path}: ${d.message}\n`);
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function readCurrent(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const flags = new Map<string, string>();
  for (let i = 0; i + 1 < rest.length; i += 2) flags.set(rest[i] as string, rest[i + 1] as string);
  const schemaPath = flags.get("--schema");
  const outPath = flags.get("--out");
  const renamePath = flags.get("--rename");
  const known = command === "generate" || command === "check" || (command === "normalize" && renamePath === undefined);
  if (!known || schemaPath === undefined || outPath === undefined || rest.length % 2 !== 0) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }

  let schema: unknown;
  let rename: Record<string, string> | undefined;
  try {
    schema = await readJson(schemaPath);
    rename = renamePath === undefined ? undefined : ((await readJson(renamePath)) as Record<string, string>);
  } catch (error) {
    report([{ path: "<input>", message: (error as Error).message }]);
    return 1;
  }
  const options = rename === undefined ? {} : { rename };

  if (command === "normalize") {
    const result = normalizeSchema(schema);
    if (!result.ok) {
      report(result.diagnostics);
      return 1;
    }
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, result.json);
    return 0;
  }

  if (command === "check") {
    const result = checkSchemaModule(schema, await readCurrent(outPath), options);
    report(result.diagnostics);
    return result.ok ? 0 : 1;
  }
  const result = generateSchemaModule(schema, options);
  if (!result.ok) {
    report(result.diagnostics);
    return 1;
  }
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, result.code);
  return 0;
}

if (process.argv[1] !== undefined && (await realpath(process.argv[1])) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
