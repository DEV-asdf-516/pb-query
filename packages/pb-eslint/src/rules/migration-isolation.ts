import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { isGlobalReference } from "../api/index.js";
import { createRule } from "./create-rule.js";

type Options = [{ allow?: string[] }];

export default createRule<Options, "isolatedImport">({
  name: "migration-isolation",
  meta: {
    type: "suggestion",
    docs: {
      description: "Keep migrations self-contained: disallow import and require in the files this rule is enabled for, except allowed specifiers.",
    },
    schema: [
      {
        type: "object",
        properties: { allow: { type: "array", items: { type: "string" }, uniqueItems: true } },
        additionalProperties: false,
      },
    ],
    messages: {
      isolatedImport:
        "Migrations must stay self-contained: '{{source}}' is loaded from another module, so later changes to it would change what this migration does.",
    },
  },
  defaultOptions: [{ allow: [] }],
  create(context, [{ allow = [] }]) {
    const allowed = new Set(allow);
    const check = (node: TSESTree.Node, source: TSESTree.Node | null | undefined) => {
      const specifier = source?.type === AST_NODE_TYPES.Literal && typeof source.value === "string" ? source.value : undefined;
      if (specifier !== undefined && allowed.has(specifier)) return;
      context.report({ node, messageId: "isolatedImport", data: { source: specifier ?? context.sourceCode.getText(source ?? node) } });
    };
    return {
      ImportDeclaration(node) {
        if (node.importKind !== "type") check(node, node.source);
      },
      ImportExpression: (node) => check(node, node.source),
      ExportAllDeclaration(node) {
        if (node.exportKind !== "type") check(node, node.source);
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null && node.exportKind !== "type") check(node, node.source);
      },
      CallExpression(node) {
        if (node.callee.type === AST_NODE_TYPES.Identifier && isGlobalReference(context, node.callee, "require")) check(node, node.arguments[0]);
      },
    };
  },
});
