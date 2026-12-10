import { builtinModules } from "node:module";
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from "@typescript-eslint/utils";
import { isGlobalReference } from "../api/index.js";
import { createRule } from "./create-rule.js";

const BUILTINS = new Set(builtinModules);
const NODE_GLOBALS = ["process", "Buffer", "__dirname", "__filename"];

function isBuiltin(source: string): boolean {
  return source.startsWith("node:") || BUILTINS.has(source) || BUILTINS.has(source.split("/")[0] ?? source);
}

export default createRule({
  name: "no-node-in-jsvm",
  meta: {
    type: "problem",
    docs: { description: "Disallow Node.js built-in modules and globals in code that runs inside the PocketBase JSVM (goja)." },
    schema: [],
    messages: {
      nodeModule: "'{{source}}' is a Node.js built-in module, which the PocketBase JSVM does not provide.",
      nodeGlobal: "'{{name}}' is a Node.js global, which the PocketBase JSVM does not provide.",
    },
  },
  defaultOptions: [],
  create(context) {
    const checkSource = (source: TSESTree.Node | null | undefined) => {
      if (source?.type !== AST_NODE_TYPES.Literal || typeof source.value !== "string" || !isBuiltin(source.value)) return;
      context.report({ node: source, messageId: "nodeModule", data: { source: source.value } });
    };
    return {
      ImportDeclaration: (node) => checkSource(node.source),
      ImportExpression: (node) => checkSource(node.source),
      ExportAllDeclaration: (node) => checkSource(node.source),
      ExportNamedDeclaration: (node) => checkSource(node.source),
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === AST_NODE_TYPES.TSExternalModuleReference) checkSource(node.moduleReference.expression);
      },
      CallExpression(node) {
        if (node.callee.type === AST_NODE_TYPES.Identifier && isGlobalReference(context, node.callee, "require")) checkSource(node.arguments[0]);
      },
      "Program:exit"(program) {
        const globalScope = context.sourceCode.getScope(program);
        for (const name of NODE_GLOBALS) {
          const variable = globalScope.set.get(name);
          const references: TSESLint.Scope.Reference[] = [
            ...(variable !== undefined && variable.defs.length === 0 ? variable.references : []),
            ...globalScope.through.filter((reference) => reference.identifier.name === name),
          ];
          for (const reference of references) {
            context.report({ node: reference.identifier, messageId: "nodeGlobal", data: { name } });
          }
        }
      },
    };
  },
});
