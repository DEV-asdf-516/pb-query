import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { identifyApiCall, isGlobalReference, isPbQueryRead, isPbQueryWrite, type ApiCall } from "../api/index.js";
import { createRule } from "./create-rule.js";

type Options = [{ layers: { name: string; files: string[] }[]; allow: { from: string; to: string[] }[]; dbAccess?: string[]; transactionControl?: string[] }];

/** Extensions tried for extension-less or `.js` specifiers that point at TypeScript sources. */
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", "/index.ts", "/index.js"];

/** Glob (`**`, `*`, `?`) matched against a cwd-relative posix path. */
function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] ?? "";
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/** pb-query adapter terminals that run a query, a write or a request; building a query or a batch executes nothing. */
function isPbQueryDbAccess(call: Extract<ApiCall, { kind: "pbQuery" }>): boolean {
  return isPbQueryRead(call) || isPbQueryWrite(call);
}

/**
 * App calls that touch the database (dbx chains start at app.db()); the JS SDK talks to the Record API, not the database.
 * runInTransaction counts only while transaction starts have no permission of their own (no transactionControl option).
 */
function isDbAccess(call: ApiCall, transactionControl: boolean): boolean {
  if (call.kind === "pbQuery") return isPbQueryDbAccess(call);
  if (call.kind !== "app") return false;
  return (
    call.method === "db" ||
    call.method === "recordQuery" ||
    (call.method === "runInTransaction" && !transactionControl) ||
    call.method.startsWith("find") ||
    call.method.startsWith("count") ||
    call.method.startsWith("save") ||
    call.method.startsWith("delete")
  );
}

export default createRule<Options, "forbiddenImport" | "dbAccess" | "transactionControl">({
  name: "layer-boundaries",
  meta: {
    type: "suggestion",
    docs: { description: "Enforce user-defined import boundaries between layers and keep PocketBase database access in the configured layers." },
    schema: [
      {
        type: "object",
        properties: {
          layers: {
            type: "array",
            items: {
              type: "object",
              properties: { name: { type: "string" }, files: { type: "array", items: { type: "string" }, minItems: 1 } },
              required: ["name", "files"],
              additionalProperties: false,
            },
          },
          allow: {
            type: "array",
            items: {
              type: "object",
              properties: { from: { type: "string" }, to: { type: "array", items: { type: "string" } } },
              required: ["from", "to"],
              additionalProperties: false,
            },
          },
          dbAccess: { type: "array", items: { type: "string" } },
          transactionControl: { type: "array", items: { type: "string" } },
        },
        required: ["layers", "allow"],
        additionalProperties: false,
      },
    ],
    messages: {
      forbiddenImport: "Layer '{{from}}' may not import from layer '{{to}}'.",
      dbAccess: "Layer '{{layer}}' may not access the database ('{{method}}'); only {{allowed}} may.",
      transactionControl: "Layer '{{layer}}' may not start a transaction with runInTransaction(); only the layers in transactionControl may.",
    },
  },
  defaultOptions: [{ layers: [], allow: [] }],
  create(context, [{ layers, allow, dbAccess, transactionControl }]) {
    const matchers = layers.map((layer) => ({ name: layer.name, patterns: layer.files.map(globToRegExp) }));
    const layerOf = (absolute: string): string | undefined => {
      const path = relative(context.cwd, absolute).split(sep).join("/");
      return matchers.find((layer) => layer.patterns.some((pattern) => pattern.test(path)))?.name;
    };
    const fileLayer = layerOf(context.filename);
    if (fileLayer === undefined) return {};
    const permitted = new Set(allow.filter((rule) => rule.from === fileLayer).flatMap((rule) => rule.to));

    const checkImport = (source: TSESTree.Node | null | undefined) => {
      if (source?.type !== AST_NODE_TYPES.Literal || typeof source.value !== "string") return;
      const specifier = source.value;
      if (!specifier.startsWith(".") && !isAbsolute(specifier)) return;
      const target = resolve(dirname(context.filename), specifier);
      const candidates = [...RESOLVE_SUFFIXES.map((suffix) => target + suffix), target.replace(/\.(m|c)?js$/, ".$1ts")];
      const targetLayer = candidates.map(layerOf).find((layer) => layer !== undefined);
      if (targetLayer === undefined || targetLayer === fileLayer || permitted.has(targetLayer)) return;
      context.report({ node: source, messageId: "forbiddenImport", data: { from: fileLayer, to: targetLayer } });
    };

    return {
      ImportDeclaration: (node) => checkImport(node.source),
      ImportExpression: (node) => checkImport(node.source),
      ExportAllDeclaration: (node) => checkImport(node.source),
      ExportNamedDeclaration: (node) => checkImport(node.source),
      CallExpression(node) {
        if (node.callee.type === AST_NODE_TYPES.Identifier && isGlobalReference(context, node.callee, "require")) {
          checkImport(node.arguments[0]);
          return;
        }
        if (dbAccess === undefined && transactionControl === undefined) return;
        const call = identifyApiCall(node, context);
        if (call === undefined) return;
        if (transactionControl !== undefined && call.kind === "app" && call.method === "runInTransaction") {
          if (!transactionControl.includes(fileLayer)) context.report({ node, messageId: "transactionControl", data: { layer: fileLayer } });
          return;
        }
        if (dbAccess === undefined || dbAccess.includes(fileLayer) || !isDbAccess(call, transactionControl !== undefined)) return;
        context.report({ node, messageId: "dbAccess", data: { layer: fileLayer, method: call.method, allowed: dbAccess.join(", ") || "no layer" } });
      },
    };
  },
});
