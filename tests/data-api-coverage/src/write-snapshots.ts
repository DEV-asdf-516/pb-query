import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractJsvm } from "./extract.js";
import { readInstalledSdk, workspaceRoot } from "./load.js";

const write = (name: string, items: unknown) => {
  const path = join(workspaceRoot, "sources", name);
  writeFileSync(path, `${JSON.stringify(items, null, 2)}\n`);
  console.info(`Wrote ${path}`);
};

const typesFile = process.argv[2];
write("sdk.json", readInstalledSdk().items);
if (typesFile === undefined) console.info("Kept sources/jsvm.json: pass the pb_data/types.d.ts of a started PocketBase binary to rewrite it");
else write("jsvm.json", extractJsvm(readFileSync(typesFile, "utf8")));
