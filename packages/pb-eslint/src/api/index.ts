import { ASTUtils, AST_NODE_TYPES, type TSESLint, type TSESTree } from "@typescript-eslint/utils";

/**
 * The single place that decides whether a node is a real PocketBase SDK, JSVM or dbx call (DEC-013).
 * Tracking is syntactic and file-local: const bindings, aliases, destructuring and handler/transaction parameters are
 * followed, while values passed through other functions, mutable variables or other modules are not.
 */

export type RuleContext = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

export type QueryTarget = "filter" | "sql";

export type ApiCall =
  | { kind: "sdk"; method: string; node: TSESTree.CallExpression }
  | { kind: "app"; method: string; node: TSESTree.CallExpression }
  | { kind: "dbx"; method: string; node: TSESTree.CallExpression }
  | { kind: "db"; method: string; node: TSESTree.CallExpression };

/** Global functions whose callback arguments PocketBase runs as isolated handlers. */
const HANDLER_REGISTRARS = new Set(["routerAdd", "routerUse", "cronAdd"]);
const APP_PARAM_REGISTRARS = new Set(["migrate"]);
const APP_FILTER_METHODS = new Set(["findRecordsByFilter", "findFirstRecordByFilter"]);
const DB_TEXT_METHODS = new Set(["newQuery", "where", "andWhere", "orWhere", "having"]);

function unwrap(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSAsExpression ||
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    current.type === AST_NODE_TYPES.ChainExpression
  ) {
    current = current.expression;
  }
  return current;
}

function propertyName(member: TSESTree.MemberExpression): string | undefined {
  if (!member.computed && member.property.type === AST_NODE_TYPES.Identifier) return member.property.name;
  if (member.property.type === AST_NODE_TYPES.Literal && typeof member.property.value === "string") return member.property.value;
  return undefined;
}

function variableOf(context: RuleContext, identifier: TSESTree.Identifier): TSESLint.Scope.Variable | null {
  return ASTUtils.findVariable(context.sourceCode.getScope(identifier), identifier);
}

/** True when the identifier refers to a global (not declared anywhere in the file), so a shadowed $app is not global. */
export function isGlobalReference(context: RuleContext, identifier: TSESTree.Identifier, name: string): boolean {
  if (identifier.name !== name) return false;
  const variable = variableOf(context, identifier);
  return variable === null || variable.defs.length === 0;
}

/** The initializer of a const binding, following plain `const a = b` declarations. */
function constInit(context: RuleContext, identifier: TSESTree.Identifier): TSESTree.Node | undefined {
  const variable = variableOf(context, identifier);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def === undefined || def.type !== "Variable") return undefined;
  const declarator = def.node;
  if (declarator.parent.kind !== "const" || declarator.init === null) return undefined;
  if (declarator.id.type === AST_NODE_TYPES.Identifier) return declarator.init;
  return undefined;
}

function isRequireOf(context: RuleContext, node: TSESTree.Node, source: string): boolean {
  const call = unwrap(node);
  return (
    call.type === AST_NODE_TYPES.CallExpression &&
    call.callee.type === AST_NODE_TYPES.Identifier &&
    isGlobalReference(context, call.callee, "require") &&
    call.arguments[0]?.type === AST_NODE_TYPES.Literal &&
    call.arguments[0].value === source
  );
}

/** Is this expression the PocketBase SDK client constructor (default export of 'pocketbase')? */
function isSdkConstructor(context: RuleContext, node: TSESTree.Node, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 8) return false;
  if (isRequireOf(context, expression, "pocketbase")) return true;
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return propertyName(expression) === "default" && isRequireOf(context, expression.object, "pocketbase");
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) return false;
  const variable = variableOf(context, expression);
  const def = variable?.defs[0];
  if (def === undefined) return false;
  if (def.type === "ImportBinding") {
    const declaration = def.parent;
    if (declaration.type !== AST_NODE_TYPES.ImportDeclaration || declaration.source.value !== "pocketbase") return false;
    const specifier = def.node;
    return (
      specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier ||
      (specifier.type === AST_NODE_TYPES.ImportSpecifier &&
        specifier.imported.type === AST_NODE_TYPES.Identifier &&
        specifier.imported.name === "default")
    );
  }
  if (def.type === "Variable") {
    const declarator = def.node;
    // const { default: PocketBase } = require("pocketbase")
    if (declarator.id.type === AST_NODE_TYPES.ObjectPattern && declarator.init !== null && isRequireOf(context, declarator.init, "pocketbase")) {
      return declarator.id.properties.some(
        (property) =>
          property.type === AST_NODE_TYPES.Property &&
          property.key.type === AST_NODE_TYPES.Identifier &&
          property.key.name === "default" &&
          property.value.type === AST_NODE_TYPES.Identifier &&
          property.value.name === expression.name,
      );
    }
    const init = constInit(context, expression);
    return init !== undefined && isSdkConstructor(context, init, depth + 1);
  }
  return false;
}

/** Is this expression a PocketBase SDK client instance (`new PocketBase(...)` or a const alias of one)? */
export function isSdkClient(context: RuleContext, node: TSESTree.Node, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 8) return false;
  if (expression.type === AST_NODE_TYPES.NewExpression) return isSdkConstructor(context, expression.callee);
  if (expression.type !== AST_NODE_TYPES.Identifier) return false;
  const init = constInit(context, expression);
  return init !== undefined && isSdkClient(context, init, depth + 1);
}

function calleeName(call: TSESTree.CallExpression): string | undefined {
  return call.callee.type === AST_NODE_TYPES.Identifier ? call.callee.name : undefined;
}

/** A global hook/route/cron registration call whose function arguments are handlers. */
export function isHandlerRegistration(context: RuleContext, call: TSESTree.CallExpression): boolean {
  const name = calleeName(call);
  if (name === undefined || call.callee.type !== AST_NODE_TYPES.Identifier) return false;
  const registrar = HANDLER_REGISTRARS.has(name) || /^on[A-Z]/.test(name);
  return registrar && isGlobalReference(context, call.callee, name);
}

/** Function arguments of a registration call, i.e. the handlers PocketBase serializes and runs in isolation. */
export function handlerFunctions(context: RuleContext, call: TSESTree.CallExpression): TSESTree.FunctionLike[] {
  if (!isHandlerRegistration(context, call)) return [];
  return call.arguments.filter(
    (arg): arg is TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression =>
      arg.type === AST_NODE_TYPES.ArrowFunctionExpression || arg.type === AST_NODE_TYPES.FunctionExpression,
  );
}

function enclosingCallOfParam(identifier: TSESTree.Identifier): { fn: TSESTree.FunctionLike; call: TSESTree.CallExpression; index: number } | undefined {
  const fn = identifier.parent;
  if (fn.type !== AST_NODE_TYPES.ArrowFunctionExpression && fn.type !== AST_NODE_TYPES.FunctionExpression) return undefined;
  const index = fn.params.indexOf(identifier);
  if (index === -1 || fn.parent.type !== AST_NODE_TYPES.CallExpression) return undefined;
  return { fn, call: fn.parent, index };
}

/** The runInTransaction call when `node` is such a call on an app receiver. */
export function transactionCall(context: RuleContext, node: TSESTree.CallExpression): TSESTree.MemberExpression | undefined {
  const callee = unwrap(node.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression || propertyName(callee) !== "runInTransaction") return undefined;
  return isAppReceiver(context, callee.object) ? callee : undefined;
}

/**
 * Is this expression a PocketBase app: the $app global, `e.app` of a hook/route/cron handler event, the app parameter
 * of migrate() and of runInTransaction callbacks, or a const alias of one?
 */
export function isAppReceiver(context: RuleContext, node: TSESTree.Node, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 8) return false;
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    if (propertyName(expression) !== "app" || expression.object.type !== AST_NODE_TYPES.Identifier) return false;
    const param = handlerParam(context, expression.object);
    return param !== undefined && param.index === 0 && isHandlerRegistration(context, param.call);
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) return false;
  if (isGlobalReference(context, expression, "$app")) return true;
  const param = handlerParam(context, expression);
  if (param !== undefined && param.index === 0) {
    const name = calleeName(param.call);
    if (name !== undefined && APP_PARAM_REGISTRARS.has(name) && param.call.callee.type === AST_NODE_TYPES.Identifier) {
      return isGlobalReference(context, param.call.callee, name);
    }
    return transactionCall(context, param.call) !== undefined;
  }
  const init = constInit(context, expression);
  return init !== undefined && isAppReceiver(context, init, depth + 1);
}

function handlerParam(context: RuleContext, identifier: TSESTree.Identifier) {
  const variable = variableOf(context, identifier);
  const def = variable?.defs[0];
  if (def === undefined || def.type !== "Parameter" || def.name.type !== AST_NODE_TYPES.Identifier) return undefined;
  return enclosingCallOfParam(def.name);
}

/** Is this expression a dbx query builder: `<app>.db()`, `<app>.recordQuery()` or anything chained or const-bound from it? */
function isDbChain(context: RuleContext, node: TSESTree.Node, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 32) return false;
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrap(expression.callee);
    if (callee.type !== AST_NODE_TYPES.MemberExpression) return false;
    const root = propertyName(callee);
    if ((root === "db" || root === "recordQuery") && isAppReceiver(context, callee.object)) return true;
    return isDbChain(context, callee.object, depth + 1);
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) return false;
  const init = constInit(context, expression);
  return init !== undefined && isDbChain(context, init, depth + 1);
}

/** Classifies a call as a PocketBase SDK, app (JSVM), $dbx or dbx builder call, or undefined for anything else. */
export function identifyApiCall(node: TSESTree.CallExpression, context: RuleContext): ApiCall | undefined {
  const callee = unwrap(node.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression) return undefined;
  const method = propertyName(callee);
  if (method === undefined) return undefined;
  const receiver = unwrap(callee.object);
  if (receiver.type === AST_NODE_TYPES.Identifier && isGlobalReference(context, receiver, "$dbx")) return { kind: "dbx", method, node };
  if (isSdkClient(context, receiver)) return { kind: "sdk", method, node };
  // pb.collection("x").getList(...)
  if (receiver.type === AST_NODE_TYPES.CallExpression) {
    const inner = unwrap(receiver.callee);
    if (inner.type === AST_NODE_TYPES.MemberExpression && propertyName(inner) === "collection" && isSdkClient(context, inner.object)) {
      return { kind: "sdk", method, node };
    }
  }
  if (isAppReceiver(context, receiver)) return { kind: "app", method, node };
  if (isDbChain(context, receiver)) return { kind: "db", method, node };
  return undefined;
}

function optionsFilter(node: TSESTree.CallExpressionArgument | undefined): TSESTree.Node | undefined {
  if (node?.type !== AST_NODE_TYPES.ObjectExpression) return undefined;
  for (const property of node.properties) {
    if (
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      property.key.name === "filter"
    ) {
      return property.value;
    }
  }
  return undefined;
}

/** Arguments of an identified call that PocketBase parses as filter or SQL text. */
export function queryTextArguments(call: ApiCall): { node: TSESTree.Node; target: QueryTarget }[] {
  const args = call.node.arguments;
  const found: { node: TSESTree.Node | undefined; target: QueryTarget }[] = [];
  switch (call.kind) {
    case "sdk":
      if (call.method === "filter") found.push({ node: args[0], target: "filter" });
      if (call.method === "getFirstListItem") found.push({ node: args[0], target: "filter" }, { node: optionsFilter(args[1]), target: "filter" });
      if (call.method === "getList") found.push({ node: optionsFilter(args[2]), target: "filter" });
      if (call.method === "getFullList") found.push({ node: optionsFilter(args[0]), target: "filter" }, { node: optionsFilter(args[1]), target: "filter" });
      break;
    case "app":
      if (APP_FILTER_METHODS.has(call.method)) found.push({ node: args[1], target: "filter" });
      break;
    case "dbx":
      if (call.method === "exp") found.push({ node: args[0], target: "sql" });
      break;
    case "db":
      if (DB_TEXT_METHODS.has(call.method)) found.push({ node: args[0], target: "sql" });
      break;
  }
  return found.filter((entry): entry is { node: TSESTree.Node; target: QueryTarget } => entry.node !== undefined);
}

/** True for `pb.filter(...)` on a real SDK client. */
export function isSdkFilterCall(context: RuleContext, node: TSESTree.Node): boolean {
  const expression = unwrap(node);
  if (expression.type !== AST_NODE_TYPES.CallExpression) return false;
  const call = identifyApiCall(expression, context);
  return call?.kind === "sdk" && call.method === "filter";
}

export { constInit, unwrap };
