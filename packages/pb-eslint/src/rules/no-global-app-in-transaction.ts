import { AST_NODE_TYPES, ASTUtils, type TSESTree } from "@typescript-eslint/utils";
import { identifyApiCall, isGlobalReference, isPbQueryJsvmObject, isQueryBuiltOutside, transactionCall, unwrap, type RuleContext } from "../api/index.js";
import { createRule } from "./create-rule.js";

const LOOPS = new Set<string>([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** The calls that run a pb-query query; building on it, compile() and .query do not use its app. */
const PB_QUERY_RUNS = new Set(["fetch", "fetchFirst", "fetchOne", "fetchAll", "fetchPage", "execute"]);

/** The callback of the innermost runInTransaction call around a node. */
function transactionCallback(context: RuleContext, node: TSESTree.Node): TSESTree.FunctionLike | undefined {
  // ESLint sets the parent of Program to null, which the types leave out.
  for (let current = node.parent; current; current = current.parent) {
    if (current.type !== AST_NODE_TYPES.ArrowFunctionExpression && current.type !== AST_NODE_TYPES.FunctionExpression) continue;
    const call = current.parent;
    if (call.type === AST_NODE_TYPES.CallExpression && call.arguments[0] === current && transactionCall(context, call) !== undefined) return current;
  }
  return undefined;
}

/** Is this member an assignment target: plain, compound (`||=`) or inside a destructuring pattern? */
function isWritten(member: TSESTree.Node): boolean {
  const parent = member.parent;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return parent.left === member;
    case AST_NODE_TYPES.Property:
      return parent.value === member && parent.parent.type === AST_NODE_TYPES.ObjectPattern;
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
      return true;
    default:
      return false;
  }
}

/**
 * From which source position an assignment inside the callback can take effect: the start of its outermost loop, because
 * an iteration reaches code above it. Inside a nested function it can run at any later time (`anytime`), for a hoisted
 * declaration even before its position.
 */
function effectOf(assignment: TSESTree.Node, callback: TSESTree.Node): { from: number; anytime: boolean } {
  let from = assignment.range[0];
  let anytime = false;
  for (let node = assignment.parent; node !== undefined && node !== callback; node = node.parent) {
    if (node.type === AST_NODE_TYPES.FunctionDeclaration) return { from: callback.range[0], anytime: true };
    const nested = node.type === AST_NODE_TYPES.FunctionExpression || node.type === AST_NODE_TYPES.ArrowFunctionExpression;
    if (nested) anytime = true;
    if (nested || LOOPS.has(node.type)) from = node.range[0];
  }
  return { from, anytime };
}

export default createRule({
  name: "no-global-app-in-transaction",
  meta: {
    type: "problem",
    docs: { description: "Disallow $app, the outer app and pb-query adapters of it inside a runInTransaction callback; use the transaction app parameter." },
    schema: [],
    messages: {
      globalApp: "$app inside runInTransaction runs outside the transaction; use the callback's transaction app instead.",
      outerApp: "The outer app inside runInTransaction runs outside the transaction; use the callback's transaction app instead.",
      outerAdapter:
        "This pb-query context or adapter was created outside runInTransaction: it runs outside the transaction, and a write through it can hang. Create one from the callback's transaction app.",
      outerQuery:
        "This pb-query query was built outside runInTransaction: {{method}}() runs it outside the transaction, and a write can hang. Build it from the callback's transaction app; its .query can still be used as a subquery.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call?.kind === "pbQuery" && call.adapter !== "sdkRecords" && PB_QUERY_RUNS.has(call.method)) {
          const around = transactionCallback(context, node);
          const query = (unwrap(node.callee) as TSESTree.MemberExpression).object;
          if (around !== undefined && isQueryBuiltOutside(context, query, around)) {
            context.report({ node, messageId: "outerQuery", data: { method: call.method } });
          }
          return;
        }
        const member = transactionCall(context, node);
        const callback = node.arguments[0];
        if (
          member === undefined ||
          (callback?.type !== AST_NODE_TYPES.ArrowFunctionExpression && callback?.type !== AST_NODE_TYPES.FunctionExpression)
        ) {
          return;
        }
        const receiver = unwrap(member.object);
        const root = receiver.type === AST_NODE_TYPES.MemberExpression ? unwrap(receiver.object) : receiver;
        const rootVariable =
          root.type === AST_NODE_TYPES.Identifier ? ASTUtils.findVariable(context.sourceCode.getScope(root), root) : null;
        const isOuterAppMember = (node: TSESTree.Node): node is TSESTree.MemberExpression =>
          node.type === AST_NODE_TYPES.MemberExpression &&
          !node.computed &&
          node.property.type === AST_NODE_TYPES.Identifier &&
          node.property.name === "app" &&
          node.object.type === AST_NODE_TYPES.Identifier &&
          ASTUtils.findVariable(context.sourceCode.getScope(node.object), node.object) === rootVariable;
        const txParam = callback.params[0];
        // `e.app = tx` as a direct statement of the callback body makes e.app the transaction app from there on.
        const isTxReassignment = (node: TSESTree.Node): node is TSESTree.AssignmentExpression =>
          node.type === AST_NODE_TYPES.AssignmentExpression &&
          node.operator === "=" &&
          isOuterAppMember(node.left) &&
          node.right.type === AST_NODE_TYPES.Identifier &&
          txParam?.type === AST_NODE_TYPES.Identifier &&
          ASTUtils.findVariable(context.sourceCode.getScope(node.right), node.right)?.defs[0]?.name === txParam;
        // Positions from which e.app is (true) or may no longer be (false) the transaction app; the latest one before a use decides.
        const changes: { from: number; inTransaction: boolean }[] = [];
        // From here on a nested function may replace e.app again, so no later assignment restores the exemption.
        let voidFrom = Infinity;
        if (receiver.type === AST_NODE_TYPES.MemberExpression && callback.body.type === AST_NODE_TYPES.BlockStatement) {
          for (const statement of callback.body.body) {
            if (statement.type === AST_NODE_TYPES.ExpressionStatement && isTxReassignment(statement.expression)) {
              changes.push({ from: statement.range[0], inTransaction: true });
            }
          }
          for (const { identifier } of context.sourceCode.getScope(callback).through) {
            const member = identifier.parent;
            if (member === undefined || !isOuterAppMember(member) || !isWritten(member)) continue;
            if (member.parent !== undefined && isTxReassignment(member.parent)) continue;
            const { from, anytime } = effectOf(member, callback);
            changes.push({ from, inTransaction: false });
            if (anytime) voidFrom = Math.min(voidFrom, from);
          }
          changes.sort((a, b) => a.from - b.from);
        }
        const isTransactionAppAt = (position: number) => {
          if (changes.some((change) => change.inTransaction && change.from === position)) return true;
          const latest = changes.filter((change) => change.from <= position).at(-1);
          return position < voidFrom && latest?.inTransaction === true;
        };
        for (const reference of context.sourceCode.getScope(callback).through) {
          const identifier = reference.identifier;
          if (identifier.type !== AST_NODE_TYPES.Identifier) continue;
          if (isGlobalReference(context, identifier, "$app")) {
            context.report({ node: identifier, messageId: "globalApp" });
            continue;
          }
          if (isPbQueryJsvmObject(context, identifier)) {
            context.report({ node: identifier, messageId: "outerAdapter" });
            continue;
          }
          if (rootVariable === null || rootVariable.defs.length === 0 || reference.resolved !== rootVariable) continue;
          // For e.app receivers only `e.app` is the outer app; other uses of `e` (e.request, ...) are fine.
          const usesApp =
            receiver.type !== AST_NODE_TYPES.MemberExpression ||
            (identifier.parent.type === AST_NODE_TYPES.MemberExpression &&
              identifier.parent.object === identifier &&
              !identifier.parent.computed &&
              identifier.parent.property.type === AST_NODE_TYPES.Identifier &&
              identifier.parent.property.name === "app");
          if (usesApp && !isTransactionAppAt(identifier.range[0])) context.report({ node: identifier.parent.type === AST_NODE_TYPES.MemberExpression && receiver.type === AST_NODE_TYPES.MemberExpression ? identifier.parent : identifier, messageId: "outerApp" });
        }
      },
    };
  },
});
