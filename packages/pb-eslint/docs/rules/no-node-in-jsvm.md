# pb/no-node-in-jsvm

Disallows Node.js built-in modules and Node.js globals in code that runs inside the PocketBase JSVM (goja).

PocketBase hooks and migrations run in goja, which has no Node.js runtime. Imports or `require()` of built-in
modules (`fs`, `node:path`, `child_process`, ...) and the globals `process`, `Buffer`, `__dirname` and `__filename`
fail at runtime. Use the PocketBase equivalents (`$os`, `$filepath`, `$filesystem`, `__hooks`, ...) instead.

`configs.jsvm(files)` enables this rule for the given files only. It is not part of `configs.recommended`,
because Node.js code that uses the PocketBase SDK may load built-in modules.

## Options

None.

## Examples

Incorrect:

```js
import fs from "node:fs";
const path = require("path");
import os = require("os"); // TypeScript import-equals
routerAdd("GET", "/env", (e) => e.json(200, { env: process.env.MODE }));
```

Correct:

```js
routerAdd("GET", "/file", (e) => e.json(200, { data: toString($os.readFile(`${__hooks}/data.json`)) }));
```

## Limits

Built-ins are recognised from static import, export-from, `import()`, `require()` and TypeScript
`import x = require("...")` sources and from the Node.js built-in module list. Modules loaded under computed names and globals reached through other objects
(`globalThis.process`) are not detected. A locally declared `process` or `require` is not a Node.js global and is
not reported.
