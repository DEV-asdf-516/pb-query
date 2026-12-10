import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { identifyApiCall, unwrap, type ApiCall } from "../api/index.js";
import { createRule } from "./create-rule.js";

type Options = [{ includeWrites?: boolean }];

const SDK_READS = new Set(["getList", "getFullList", "getOne", "getFirstListItem"]);
const SDK_WRITES = new Set(["create", "update", "delete"]);
const DB_READS = new Set(["all", "one", "row", "rows", "column", "model"]);
const DB_WRITES = new Set(["execute"]);
/** pb-query adapter terminals; createDbx's update/deleteFrom/insertInto only start a builder that execute() runs. */
const PB_QUERY_READS = new Set(["fetch", "fetchFirst", "fetchOne", "fetchAll", "fetchPage", "getOne"]);
const PB_QUERY_RECORD_WRITES = new Set(["create", "update", "delete"]);
const ITERATION_METHODS = new Set([
  "forEach",
  "map",
  "flatMap",
  "filter",
  "reduce",
  "reduceRight",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
]);

function isRead(call: ApiCall): boolean {
  if (call.kind === "sdk") return SDK_READS.has(call.method);
  if (call.kind === "app") return call.method.startsWith("find");
  if (call.kind === "pbQuery") return PB_QUERY_READS.has(call.method);
  return call.kind === "db" && DB_READS.has(call.method);
}

function isWrite(call: ApiCall): boolean {
  if (call.kind === "sdk") return SDK_WRITES.has(call.method);
  if (call.kind === "app") return call.method.startsWith("save") || call.method.startsWith("delete");
  if (call.kind === "pbQuery") return call.adapter === "dbx" ? call.method === "execute" : PB_QUERY_RECORD_WRITES.has(call.method);
  return call.kind === "db" && DB_WRITES.has(call.method);
}

/** Is `child` a part of `loop` that runs once per iteration (not the iterable or the init clause)? */
function repeatsIn(loop: TSESTree.Node, child: TSESTree.Node): boolean {
  switch (loop.type) {
    case AST_NODE_TYPES.ForStatement:
      return child !== loop.init;
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return child === loop.body;
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
      return true;
    default:
      return false;
  }
}

function isIterationCallback(fn: TSESTree.Node): boolean {
  const call = fn.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression || !call.arguments.includes(fn as TSESTree.CallExpressionArgument)) return false;
  const callee = unwrap(call.callee);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    ITERATION_METHODS.has(callee.property.name)
  );
}

/** True when the call runs once per iteration of an enclosing loop or array iteration callback in the same function. */
function inLoop(node: TSESTree.Node): boolean {
  let child: TSESTree.Node = node;
  for (let current = node.parent; current !== undefined && current.type !== AST_NODE_TYPES.Program; child = current, current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionDeclaration
    ) {
      return isIterationCallback(current);
    }
    if (repeatsIn(current, child)) return true;
  }
  return false;
}

export default createRule<Options, "queryInLoop" | "writeInLoop">({
  name: "no-query-in-loop",
  meta: {
    type: "suggestion",
    docs: { description: "Disallow PocketBase reads (and optionally writes) inside loops and array iteration callbacks." },
    schema: [
      {
        type: "object",
        properties: { includeWrites: { type: "boolean" } },
        additionalProperties: false,
      },
    ],
    messages: {
      queryInLoop: "'{{method}}' runs one query per iteration. Fetch the rows once (for example with an in/any-of filter or a join) before the loop.",
      writeInLoop: "'{{method}}' runs one write per iteration.",
    },
  },
  defaultOptions: [{ includeWrites: false }],
  create(context, [{ includeWrites = false }]) {
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call === undefined) return;
        const messageId = isRead(call) ? "queryInLoop" : includeWrites && isWrite(call) ? "writeInLoop" : undefined;
        if (messageId === undefined || !inLoop(node)) return;
        context.report({ node, messageId, data: { method: call.method } });
      },
    };
  },
});
