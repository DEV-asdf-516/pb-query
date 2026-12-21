import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from "@typescript-eslint/utils";
import { constInit, identifyApiCall, isGlobalReference, unwrap, type ApiCall, type RuleContext } from "../api/index.js";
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
function chainOf(context: RuleContext, node: TSESTree.Node): { methods: string[]; limits: TSESTree.CallExpression[] } {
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
    if (methodsAbove > creator) continue;
    for (const limit of referenceLimits(context, identifier)) limits.add(limit);
  }
  return { methods, limits: [...limits] };
}

/** A negative number literal: no limit for dbx, an invalid count for pb-query. */
function isNegativeLiteral(node: TSESTree.Node | undefined): boolean {
  const arg = node === undefined ? undefined : unwrap(node);
  return arg?.type === AST_NODE_TYPES.UnaryExpression && arg.operator === "-" && unwrap(arg.argument).type === AST_NODE_TYPES.Literal;
}

const isZeroOrNegative = (node: TSESTree.Node | undefined) => {
  const arg = node === undefined ? undefined : unwrap(node);
  return isNegativeLiteral(arg) || (arg?.type === AST_NODE_TYPES.Literal && arg.value === 0);
};

/** Does `child` run only on some paths through `parent` (a branch, a loop body that may not run, a callback)? */
function isConditionalChild(parent: TSESTree.Node, child: TSESTree.Node): boolean {
  switch (parent.type) {
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.ConditionalExpression:
      return child !== parent.test;
    case AST_NODE_TYPES.LogicalExpression:
      return child === parent.right;
    case AST_NODE_TYPES.ForStatement:
      return child !== parent.init;
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
    case AST_NODE_TYPES.WhileStatement:
      return child === parent.body;
    case AST_NODE_TYPES.SwitchCase:
    case AST_NODE_TYPES.CatchClause:
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.FunctionExpression:
    case AST_NODE_TYPES.FunctionDeclaration:
      return true;
    case AST_NODE_TYPES.TryStatement:
      return child !== parent.block;
    default:
      return false;
  }
}

/** Does this limit() call always run before `terminal`: no branch, loop or callback separates them? */
function alwaysRunsBefore(limit: TSESTree.Node, terminal: TSESTree.Node): boolean {
  let child = limit;
  for (let parent = limit.parent; parent !== undefined; child = parent, parent = parent.parent) {
    if (parent.range[0] <= terminal.range[0] && parent.range[1] >= terminal.range[1]) return true;
    if (isConditionalChild(parent, child)) return false;
  }
  return true;
}

const COMPOUND_METHODS = new Set(["union", "unionAll", "intersect", "except"]);

/** The calls of an immutable pb-query builder chain, nearest to the terminal first, followed through const bindings. */
function chainCalls(context: RuleContext, node: TSESTree.Node): TSESTree.CallExpression[] {
  const calls: TSESTree.CallExpression[] = [];
  let current: TSESTree.Node | undefined = unwrap(node);
  for (let depth = 0; current !== undefined && depth < 64; depth++) {
    if (current.type === AST_NODE_TYPES.Identifier) {
      current = constInit(context, current);
      current = current === undefined ? undefined : unwrap(current);
      continue;
    }
    if (current.type !== AST_NODE_TYPES.CallExpression || methodOf(current) === undefined) break;
    calls.push(current);
    current = unwrap((unwrap(current.callee) as TSESTree.MemberExpression).object);
  }
  return calls;
}

/** Is this expression a pb-query namespace import (`import * as q from "pb-query/sql"`), directly or through any depth of `const` aliases? */
function isPbQueryNamespace(context: RuleContext, node: TSESTree.Node): boolean {
  const target = resolveConstChain(context, node);
  if (target.type !== AST_NODE_TYPES.Identifier) return false;
  const def = ASTUtils.findVariable(context.sourceCode.getScope(target), target)?.defs[0];
  return (
    def?.type === "ImportBinding" &&
    def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
    /^pb-query(\/|$)/.test(String(def.parent.source.value))
  );
}

/** The pb-query export a callee is: an import specifier, a member of a namespace import (or of a const alias of one), or a const alias or destructured binding of any of these. */
function pbQueryExport(context: RuleContext, callee: TSESTree.Node, depth = 0): string | undefined {
  const node = unwrap(callee);
  if (depth > 8) return undefined;
  if (node.type === AST_NODE_TYPES.MemberExpression) {
    if (node.computed || node.property.type !== AST_NODE_TYPES.Identifier) return undefined;
    return isPbQueryNamespace(context, node.object) ? node.property.name : undefined;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) return undefined;
  const def = ASTUtils.findVariable(context.sourceCode.getScope(node), node)?.defs[0];
  if (def?.type === "ImportBinding") {
    if (def.node.type !== AST_NODE_TYPES.ImportSpecifier || def.parent?.type !== AST_NODE_TYPES.ImportDeclaration) return undefined;
    if (!/^pb-query(\/|$)/.test(String(def.parent.source.value))) return undefined;
    return def.node.imported.type === AST_NODE_TYPES.Identifier ? def.node.imported.name : String(def.node.imported.value);
  }
  const init = constInit(context, node);
  if (init !== undefined) return pbQueryExport(context, init, depth + 1);
  // const { value: v } = <namespace>: the property key is the export.
  if (def?.type !== "Variable" || def.node.parent.kind !== "const" || def.node.id.type !== AST_NODE_TYPES.ObjectPattern || def.node.init === null) return undefined;
  if (!isPbQueryNamespace(context, def.node.init)) return undefined;
  const property = def.node.id.properties.find((p) => p.type === AST_NODE_TYPES.Property && p.value.type === AST_NODE_TYPES.Identifier && p.value.name === node.name);
  return property?.type === AST_NODE_TYPES.Property && !property.computed && property.key.type === AST_NODE_TYPES.Identifier ? property.key.name : undefined;
}

/** The final initializer of a value reached through any depth of `const` aliases (an unresolvable identifier stays as it is). */
function resolveConstChain(context: RuleContext, node: TSESTree.Node): TSESTree.Node {
  let current = unwrap(node);
  for (let depth = 0; current.type === AST_NODE_TYPES.Identifier && depth < 32; depth++) {
    const init = constInit(context, current);
    if (init === undefined) break;
    current = unwrap(init);
  }
  return current;
}

/**
 * A limit() argument built by a pb-query SQL expression builder (value(-1), add(a, b), a const alias of one, ...) whose
 * value is not a known non-negative constant: it may be negative, which SQLite reads as no limit, so it is no proven
 * bound. Only value(<non-negative numeric literal>) is proven.
 */
function isUnprovenSqlExpressionLimit(context: RuleContext, node: TSESTree.Node | undefined): boolean {
  const arg = node === undefined ? undefined : resolveConstChain(context, node);
  if (arg?.type !== AST_NODE_TYPES.CallExpression) return false;
  const name = pbQueryExport(context, arg.callee);
  if (name === undefined) return false;
  const operand = arg.arguments.length === 1 ? unwrap(arg.arguments[0] as TSESTree.Node) : undefined;
  const constant = name === "value" && operand?.type === AST_NODE_TYPES.Literal && typeof operand.value === "number" && operand.value >= 0;
  return !constant;
}

type Bound = "bounded" | "unbounded" | "invalid";

/**
 * The bound of the rows a pb-query builder returns: its last limit() before any compound step (a negative literal is
 * an invalid argument, reported on its own), or, for a compound without its own limit, the bounds of all its members.
 */
function finalBound(context: RuleContext, node: TSESTree.Node, depth = 0): Bound {
  if (depth > 16) return "unbounded";
  for (const call of chainCalls(context, node)) {
    const method = methodOf(call);
    if (method === "limit") {
      if (isNegativeLiteral(call.arguments[0])) return "invalid";
      return isUnprovenSqlExpressionLimit(context, call.arguments[0]) ? "unbounded" : "bounded";
    }
    if (method === undefined || !COMPOUND_METHODS.has(method)) continue;
    const member = call.arguments[0];
    const bounds = [finalBound(context, (unwrap(call.callee) as TSESTree.MemberExpression).object, depth + 1), member === undefined ? "unbounded" : finalBound(context, member, depth + 1)];
    if (bounds.includes("unbounded")) return "unbounded";
    return bounds.includes("invalid") ? "invalid" : "bounded";
  }
  return "unbounded";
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

/** The global undefined, not a local variable of that name, or a void expression. */
const isUndefined = (context: RuleContext, node: TSESTree.Node) => {
  const value = unwrap(node);
  if (value.type === AST_NODE_TYPES.UnaryExpression) return value.operator === "void";
  return value.type === AST_NODE_TYPES.Identifier && isGlobalReference(context, value, "undefined");
};

/** findByFilter options are known to carry no limit: there are none, or a spread-free object literal whose limit is absent, 0 or less, or undefined. */
function optionsWithoutLimit(context: RuleContext, options: TSESTree.Node | undefined): boolean {
  if (options === undefined || isUndefined(context, options)) return true;
  const expression = unwrap(options);
  return (
    expression.type === AST_NODE_TYPES.ObjectExpression &&
    expression.properties.every((p) => {
      if (p.type !== AST_NODE_TYPES.Property || p.computed) return false;
      const isLimit = (p.key.type === AST_NODE_TYPES.Identifier && p.key.name === "limit") || (p.key.type === AST_NODE_TYPES.Literal && p.key.value === "limit");
      return !isLimit || isZeroOrNegative(p.value) || isUndefined(context, p.value);
    })
  );
}

/** Does this terminal of a pb-query adapter other than dbx and recordSql read every record or collection there is or that matches? */
function readsEverything(context: RuleContext, call: Extract<ApiCall, { kind: "pbQuery" }>): boolean {
  const { adapter, method, node } = call;
  if (adapter === "authRecords") return /^findAll\w+ByCollection$/.test(method);
  if (adapter === "jsvmRecords" && method === "findAll") return true;
  if (adapter === "jsvmRecords" && method === "findByFilter") return optionsWithoutLimit(context, node.arguments[2]);
  if (adapter !== "jsvmRecords" && adapter !== "sdkRecords" && adapter !== "sdkCollections") return false;
  return method === "fetchAll" || (method === "fetchPage" && isZeroOrNegative(node.arguments[1]));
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
      recordsWithoutLimit:
        "{{method}}() reads every matching record. Page with a positive page size or limit(), use fetchFirst()/fetchOne(), or mark an intended full read with an eslint-disable-next-line comment and its reason.",
      invalidLimit: "limit() takes a non-negative count; pb-query rejects {{value}} before running the query.",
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
        if (call.kind === "pbQuery") {
          const receiver = (unwrap(node.callee) as TSESTree.MemberExpression).object;
          if (call.method === "limit" && (call.adapter === "dbx" || call.adapter === "recordSql") && isNegativeLiteral(node.arguments[0])) {
            context.report({ node, messageId: "invalidLimit", data: { value: context.sourceCode.getText(node.arguments[0]) } });
          } else if (readsEverything(context, call)) {
            context.report({ node, messageId: "recordsWithoutLimit", data: { method: call.method } });
          } else if (call.adapter === "recordSql" && call.method === "fetch" && finalBound(context, receiver) === "unbounded") {
            context.report({ node, messageId: "recordsWithoutLimit", data: { method: call.method } });
          } else if (call.adapter === "dbx" && call.method === "fetch") {
            // pb-query builders are immutable: only limit() calls on the chain itself bound it.
            const methods = chainCalls(context, receiver).map(methodOf);
            // RETURNING rows of a write (INSERT ... SELECT included) are as many as the rows it writes.
            const selects = !methods.includes("returning") && (methods.includes("select") || methods.includes("selectDistinct"));
            if (selects && finalBound(context, receiver) === "unbounded") context.report({ node, messageId: "pbQuerySelectWithoutLimit" });
          }
          return;
        }
        if (call.kind === "db" && (call.method === "all" || call.method === "rows")) {
          const callee = unwrap(node.callee) as TSESTree.MemberExpression;
          const chain = chainOf(context, callee.object);
          if (!chain.methods.includes("select") || chain.methods.includes("recordQuery")) return;
          const applied = chain.limits.filter((limit) => limit.range[1] <= node.range[1]).sort((a, b) => a.range[1] - b.range[1]);
          // dbx builders are mutable: the last limit() sure to run before the execution decides, and a later conditional one may undo it.
          const sure = applied.filter((limit) => alwaysRunsBefore(limit, node));
          const last = sure.at(-1);
          const undone = applied.some((limit) => last !== undefined && limit.range[0] > last.range[0] && !isBoundingLimit(limit));
          if (last === undefined || !isBoundingLimit(last) || undone) context.report({ node, messageId: "selectWithoutLimit", data: { method: call.method } });
        }
      },
    };
  },
});
