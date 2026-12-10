import rule from "../src/rules/no-node-in-jsvm.js";
import { asRule, jsvmTester, plainTester, typedFile, typedTester } from "./rule-tester.js";

jsvmTester.run("no-node-in-jsvm", asRule(rule), {
  valid: [
    'import helper from "./helper.js";',
    'const lib = require(`${__hooks}/lib.js`);',
    'import PocketBase from "pocketbase";',
    "const process = { env: {} }; process.env.X;",
    'function load(require) { return require("fs"); }',
    "const data = $os.readFile('a.txt');",
  ],
  invalid: [
    { code: 'import fs from "fs";', errors: [{ messageId: "nodeModule", data: { source: "fs" } }] },
    { code: 'import { readFile } from "node:fs/promises";', errors: [{ messageId: "nodeModule" }] },
    { code: 'const path = require("path");', errors: [{ messageId: "nodeModule" }] },
    { code: 'export * from "node:os";', errors: [{ messageId: "nodeModule" }] },
    { code: 'await import("child_process");', errors: [{ messageId: "nodeModule" }] },
    {
      code: "routerAdd('GET', '/x', (e) => e.json(200, { env: process.env.X, dir: __dirname, file: __filename, b: Buffer.from('a') }));",
      errors: [
        { messageId: "nodeGlobal", data: { name: "process" } },
        { messageId: "nodeGlobal", data: { name: "__dirname" } },
        { messageId: "nodeGlobal", data: { name: "__filename" } },
        { messageId: "nodeGlobal", data: { name: "Buffer" } },
      ],
    },
  ],
});

plainTester.run("no-node-in-jsvm (configured node globals)", asRule(rule), {
  valid: [],
  invalid: [
    {
      code: "/* global process */ process.exit(1);",
      errors: [{ messageId: "nodeGlobal", data: { name: "process" } }],
    },
  ],
});

typedTester.run("no-node-in-jsvm (TypeScript)", asRule(rule), {
  valid: [{ filename: typedFile, code: 'import helper = require("./helper.js"); export { helper };' }],
  invalid: [
    { filename: typedFile, code: 'import fs = require("fs"); export { fs };', errors: [{ messageId: "nodeModule", data: { source: "fs" } }] },
  ],
});
