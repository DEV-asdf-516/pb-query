import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { identifyApiCall, isGlobalReference, unwrap } from "../api/index.js";
import { createRule } from "./create-rule.js";

type Options = [{ allow?: string[] }];

/** JSVM app methods whose first argument is a collection name or id. */
const APP_COLLECTION_METHODS = new Set([
  "findRecordById",
  "findRecordsByIds",
  "findAllRecords",
  "findFirstRecordByData",
  "findRecordsByFilter",
  "findFirstRecordByFilter",
  "findAuthRecordByEmail",
  "findCollectionByNameOrId",
  "findCachedCollectionByNameOrId",
  "countRecords",
  "recordQuery",
]);
const DB_JOIN_METHODS = new Set(["innerJoin", "leftJoin", "rightJoin"]);

export default createRule<Options, "literalName">({
  name: "prefer-typed-fields",
  meta: {
    type: "suggestion",
    docs: {
      description: "Prefer collection and table names taken from typed schema objects over string literals in PocketBase API calls.",
    },
    schema: [
      {
        type: "object",
        properties: { allow: { type: "array", items: { type: "string" }, uniqueItems: true } },
        additionalProperties: false,
      },
    ],
    messages: {
      literalName:
        "'{{name}}' is a hard-coded collection or table name. Take it from a typed schema object so renames and typos are caught by the type checker.",
    },
  },
  defaultOptions: [{ allow: [] }],
  create(context, [{ allow = [] }]) {
    const allowed = new Set(allow);
    // migration-isolation forbids importing schema objects in migrations, so names inside migrate() callbacks stay literal.
    const inMigrateCallback = (node: TSESTree.Node) =>
      context.sourceCode.getAncestors(node).some(
        (ancestor) =>
          (ancestor.type === AST_NODE_TYPES.ArrowFunctionExpression || ancestor.type === AST_NODE_TYPES.FunctionExpression) &&
          ancestor.parent.type === AST_NODE_TYPES.CallExpression &&
          ancestor.parent.arguments.includes(ancestor) &&
          ancestor.parent.callee.type === AST_NODE_TYPES.Identifier &&
          isGlobalReference(context, ancestor.parent.callee, "migrate"),
      );
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call === undefined || inMigrateCallback(node)) return;
        const names =
          (call.kind === "sdk" && call.method === "collection") ||
          (call.kind === "app" && APP_COLLECTION_METHODS.has(call.method)) ||
          (call.kind === "db" && DB_JOIN_METHODS.has(call.method))
            ? node.arguments.slice(0, 1)
            : call.kind === "db" && call.method === "join"
              ? node.arguments.slice(1, 2)
              : call.kind === "db" && call.method === "from"
                ? node.arguments
                : [];
        for (const arg of names) {
          const expression = unwrap(arg);
          const name =
            expression.type === AST_NODE_TYPES.Literal && typeof expression.value === "string"
              ? expression.value
              : expression.type === AST_NODE_TYPES.TemplateLiteral && expression.expressions.length === 0
                ? (expression.quasis[0]?.value.cooked ?? undefined)
                : undefined;
          if (name !== undefined && !allowed.has(name)) context.report({ node: arg, messageId: "literalName", data: { name } });
        }
      },
    };
  },
});
