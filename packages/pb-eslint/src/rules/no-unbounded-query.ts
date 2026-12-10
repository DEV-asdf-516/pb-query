import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from "@typescript-eslint/utils";
import { constInit, identifyApiCall, unwrap, type RuleContext } from "../api/index.js";
import { createRule } from "./create-rule.js";

const WRAPPERS = new Set<string>([
  AST_NODE_TYPES.TSAsExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSSatisfiesExpression,
  AST_NODE_TYPES.ChainExpression,
]);

function methodOf(call: TSESTree.CallExpression): string | undefined {
  const callee = unwrap(call.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.computed || callee.property.type !== AST_NODE_TYPES.Identifier) return undefined;
  return callee.property.name;
}

function isBoundingLimit(call: TSESTree.CallExpression): boolean {
  const arg = call.arguments[0] === undefined ? undefined : unwrap(call.arguments[0]);
  return !(arg?.type === AST_NODE_TYPES.UnaryExpression && arg.operator === "-");
}

/** `.limit()` calls on the builder `identifier` refers to: on any chain started from one of its references, and through `const` bindings of such a chain (dbx builders return themselves). */
function referenceLimits(context: RuleContext, identifier: TSESTree.Identifier, seen = new Set<TSESLint.Scope.Variable>()): TSESTree.CallExpression[] {
  const variable = ASTUtils.findVariable(context.sourceCode.getScope(identifier), identifier);
  if (variable === null || seen.has(variable)) return [];
  seen.add(variable);
  return variable.references.flatMap((reference) => {
    const limits: TSESTree.CallExpression[] = [];
    let current: TSESTree.Node = reference.identifier;
    for (let parent: TSESTree.Node | undefined = current.parent; parent !== undefined; parent = current.parent) {
      if (WRAPPERS.has(parent.type)) {
        current = parent;
        continue;
      }
      if (parent.type !== AST_NODE_TYPES.MemberExpression || parent.object !== current) break;
      const call: TSESTree.Node = parent.parent;
      if (call.type !== AST_NODE_TYPES.CallExpression || call.callee !== parent) break;
      if (methodOf(call) === "limit") limits.push(call);
      current = call;
    }
    const declarator = current.parent;
    const isConstAlias =
      declarator?.type === AST_NODE_TYPES.VariableDeclarator &&
      declarator.init === current &&
      declarator.parent.kind === "const" &&
      declarator.id.type === AST_NODE_TYPES.Identifier;
    if (isConstAlias) limits.push(...referenceLimits(context, declarator.id as TSESTree.Identifier, seen));
    return limits;
  });
}

/** Methods of the builder chain behind `node`, followed through const bindings, and the limit() calls on its links and on the bindings that hold the select builder (dbx builders mutate in place). */
function chainOf(context: RuleContext, node: TSESTree.Node, followReferences = true): { methods: string[]; limits: TSESTree.CallExpression[] } {
  const methods: string[] = [];
  const limits = new Set<TSESTree.CallExpression>();
  const bindings: { identifier: TSESTree.Identifier; methodsAbove: number }[] = [];
  let current: TSESTree.Node | undefined = unwrap(node);
  for (let depth = 0; current !== undefined && depth < 64; depth++) {
    if (current.type === AST_NODE_TYPES.CallExpression) {
      const method = methodOf(current);
      if (method === undefined) break;
      methods.push(method);
      if (method === "limit") limits.add(current);
      current = unwrap((unwrap(current.callee) as TSESTree.MemberExpression).object);
    } else if (current.type === AST_NODE_TYPES.Identifier) {
      bindings.push({ identifier: current, methodsAbove: methods.length });
      current = constInit(context, current);
      current = current === undefined ? undefined : unwrap(current);
    } else {
      break;
    }
  }
  const creator = Math.max(methods.lastIndexOf("select"), methods.lastIndexOf("recordQuery"));
  for (const { identifier, methodsAbove } of bindings) {
    if (!followReferences || methodsAbove > creator) continue;
    for (const limit of referenceLimits(context, identifier)) limits.add(limit);
  }
  return { methods, limits: [...limits] };
}

/** getFullList options are known to carry no filter: every argument is a literal or a spread-free object literal. */
function fullListWithoutFilter(call: TSESTree.CallExpression): boolean {
  return call.arguments.every((arg) => {
    const expression = unwrap(arg);
    if (expression.type === AST_NODE_TYPES.Literal) return true;
    if (expression.type !== AST_NODE_TYPES.ObjectExpression) return false;
    return expression.properties.every(
      (p) =>
        p.type === AST_NODE_TYPES.Property &&
        !p.computed &&
        !(p.key.type === AST_NODE_TYPES.Identifier && p.key.name === "filter") &&
        !(p.key.type === AST_NODE_TYPES.Literal && p.key.value === "filter"),
    );
  });
}

export default createRule({
  name: "no-unbounded-query",
  meta: {
    type: "suggestion",
    docs: { description: "Disallow PocketBase reads that load a whole collection or table without a filter or limit." },
    schema: [],
    messages: {
      fullListWithoutFilter: "getFullList() without a filter loads every record of the collection. Add a filter or page with getList().",
      zeroLimit: "findRecordsByFilter() with a limit of 0 or less returns every matching record. Pass a positive limit.",
      selectWithoutLimit: "This dbx select reads every matching row with {{method}}() and no positive limit(). Add limit() or page the query.",
      pbQuerySelectWithoutLimit:
        "This pb-query select reads every matching row with fetch() and no limit(). Add limit(), or use fetchFirst()/fetchOne().",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call === undefined) return;
        if (call.kind === "sdk" && call.method === "getFullList") {
          if (fullListWithoutFilter(node)) context.report({ node, messageId: "fullListWithoutFilter" });
          return;
        }
        if (call.kind === "app" && call.method === "findRecordsByFilter") {
          const limit = node.arguments[3] === undefined ? undefined : unwrap(node.arguments[3]);
          const unlimited =
            (limit?.type === AST_NODE_TYPES.Literal && limit.value === 0) || (limit?.type === AST_NODE_TYPES.UnaryExpression && limit.operator === "-");
          if (unlimited) context.report({ node: limit, messageId: "zeroLimit" });
          return;
        }
        if (call.kind === "pbQuery" && call.adapter === "dbx" && call.method === "fetch") {
          // pb-query builders are immutable: only limit() calls on the chain itself bound it.
          const chain = chainOf(context, (unwrap(node.callee) as TSESTree.MemberExpression).object, false);
          const selects = chain.methods.includes("select") || chain.methods.includes("selectDistinct");
          if (selects && !chain.limits.some(isBoundingLimit)) context.report({ node, messageId: "pbQuerySelectWithoutLimit" });
          return;
        }
        if (call.kind === "db" && (call.method === "all" || call.method === "rows")) {
          const callee = unwrap(node.callee) as TSESTree.MemberExpression;
          const chain = chainOf(context, callee.object);
          if (!chain.methods.includes("select") || chain.methods.includes("recordQuery")) return;
          const applied = chain.limits.filter((limit) => limit.range[1] <= node.range[1]).sort((a, b) => a.range[1] - b.range[1]);
          const last = applied.at(-1);
          if (last === undefined || !isBoundingLimit(last)) context.report({ node, messageId: "selectWithoutLimit", data: { method: call.method } });
        }
      },
    };
  },
});
