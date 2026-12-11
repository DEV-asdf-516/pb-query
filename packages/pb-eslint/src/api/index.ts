import { ASTUtils, AST_NODE_TYPES, ESLintUtils, type TSESLint, type TSESTree } from "@typescript-eslint/utils";

/**
 * The single place that decides whether a node is a real PocketBase SDK, JSVM or dbx call (DEC-013).
 * Tracking is syntactic and file-local: const bindings, aliases, destructuring and handler/transaction parameters are
 * followed, while values passed through other functions, mutable variables or other modules are not.
 */

export type RuleContext = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

export type QueryTarget = "filter" | "sql";

/** pb-query adapters: createDbx, createRecords, createRecordSql and the two of createContext of pb-query/jsvm, and createRecords of pb-query/sdk. */
export type PbQueryAdapter = "dbx" | "jsvmRecords" | "recordSql" | "sdkRecords";

export type ApiCall =
  | { kind: "sdk"; method: string; node: TSESTree.CallExpression }
  | { kind: "app"; method: string; node: TSESTree.CallExpression }
  | { kind: "dbx"; method: string; node: TSESTree.CallExpression }
  | { kind: "db"; method: string; node: TSESTree.CallExpression }
  | { kind: "pbQuery"; adapter: PbQueryAdapter; method: string; node: TSESTree.CallExpression };

/** Shared ESLint settings under `pb-eslint`; nothing is configured by default. */
export interface PbEslintSettings {
  appParams: readonly string[];
  appTypes: readonly string[];
  transactionWrappers: readonly { name: string; callbackArg: number }[];
  dbxParams: readonly string[];
  dbxTypes: readonly string[];
  dbParams: readonly string[];
  dbTypes: readonly string[];
}

type ReceiverRole = "app" | "dbx" | "db";

/** pb-query/jsvm type names per receiver role, matched only when declared inside a pb-query package directory. */
const PB_QUERY_TYPES: Record<ReceiverRole, readonly string[]> = {
  app: ["JsvmApp", "JsvmDbApp", "JsvmRecordsApp", "JsvmRecordSqlApp"],
  dbx: ["JsvmDbx"],
  db: ["JsvmDb"],
};
/** Declaration files of the pb-query package: its published dist or its workspace sources. */
const PB_QUERY_DECLARATION = /[\\/]pb-query[\\/](?:dist|src)[\\/]/;
const PB_QUERY_FACTORIES: Record<string, Record<string, PbQueryAdapter>> = {
  "pb-query/jsvm": { createDbx: "dbx", createRecords: "jsvmRecords", createRecordSql: "recordSql" },
  "pb-query/sdk": { createRecords: "sdkRecords" },
};

/** Global functions whose callback arguments PocketBase runs as isolated handlers. */
const HANDLER_REGISTRARS = new Set(["routerAdd", "routerUse", "cronAdd"]);
const APP_PARAM_REGISTRARS = new Set(["migrate"]);
const APP_FILTER_METHODS = new Set(["findRecordsByFilter", "findFirstRecordByFilter"]);
const DB_TEXT_METHODS = new Set(["newQuery", "where", "andWhere", "orWhere", "having"]);
/** db chain methods whose every argument is SQL text naming columns or expressions (identifier sinks). */
const DB_IDENTIFIER_METHODS = new Set(["select", "andSelect", "orderBy", "andOrderBy", "groupBy", "andGroupBy"]);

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

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function pbEslintSettings(context: RuleContext): PbEslintSettings {
  const raw = (context.settings["pb-eslint"] ?? {}) as Record<string, unknown>;
  const wrappers = Array.isArray(raw.transactionWrappers) ? (raw.transactionWrappers as unknown[]) : [];
  return {
    appParams: stringList(raw.appParams),
    appTypes: stringList(raw.appTypes),
    transactionWrappers: wrappers.filter(
      (wrapper): wrapper is { name: string; callbackArg: number } =>
        typeof wrapper === "object" &&
        wrapper !== null &&
        typeof (wrapper as { name?: unknown }).name === "string" &&
        typeof (wrapper as { callbackArg?: unknown }).callbackArg === "number",
    ),
    dbxParams: stringList(raw.dbxParams),
    dbxTypes: stringList(raw.dbxTypes),
    dbParams: stringList(raw.dbParams),
    dbTypes: stringList(raw.dbTypes),
  };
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
  if (isParameterReceiver(context, expression, "app")) return true;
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

/** The parameter an identifier resolves to (not a shadowing local or an outer same-named binding). */
function parameterOf(context: RuleContext, identifier: TSESTree.Identifier): TSESTree.Identifier | undefined {
  const variable = variableOf(context, identifier);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def === undefined || def.type !== "Parameter") return undefined;
  return def.name.type === AST_NODE_TYPES.Identifier ? def.name : undefined;
}

/** Type names of the type of a binding and of the members of its unions and intersections, with their declaration files. */
function typeNames(context: RuleContext, param: TSESTree.Identifier | TSESTree.ObjectPattern): { name: string; file: string }[] | undefined {
  if (!context.sourceCode.parserServices?.program) return undefined;
  const services = ESLintUtils.getParserServices(context);
  const type = services.getTypeAtLocation(param);
  const parts = type.isUnion() || type.isIntersection() ? [type, ...type.types] : [type];
  return parts.flatMap((part) => {
    const symbol = part.aliasSymbol ?? part.getSymbol();
    if (symbol === undefined) return [];
    const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? "";
    return [{ name: symbol.getName(), file }];
  });
}

function annotationName(param: TSESTree.Identifier): string | undefined {
  const annotation = param.typeAnnotation?.typeAnnotation;
  if (annotation?.type !== AST_NODE_TYPES.TSTypeReference) return undefined;
  const name = annotation.typeName;
  return name.type === AST_NODE_TYPES.Identifier ? name.name : name.type === AST_NODE_TYPES.TSQualifiedName ? name.right.name : undefined;
}

/**
 * The receiver role of a function parameter: with type information its declared type (a pb-query/jsvm type or a
 * settings-named type), without it its name in the *Params settings; a type annotation naming a *Types setting counts
 * either way.
 */
function parameterRole(context: RuleContext, param: TSESTree.Identifier): ReceiverRole | undefined {
  const settings = pbEslintSettings(context);
  const roles: { role: ReceiverRole; params: readonly string[]; types: readonly string[] }[] = [
    { role: "app", params: settings.appParams, types: settings.appTypes },
    { role: "dbx", params: settings.dbxParams, types: settings.dbxTypes },
    { role: "db", params: settings.dbParams, types: settings.dbTypes },
  ];
  const names = typeNames(context, param);
  const annotated = annotationName(param);
  for (const { role, params, types } of roles) {
    if (annotated !== undefined && types.includes(annotated)) return role;
    if (names === undefined) {
      if (params.includes(param.name)) return role;
      continue;
    }
    const pbQuery = PB_QUERY_TYPES[role];
    if (names.some(({ name, file }) => types.includes(name) || (pbQuery.includes(name) && PB_QUERY_DECLARATION.test(file)))) return role;
  }
  return undefined;
}

/** The first parameter of a callback passed at the configured argument index of a configured transaction wrapper. */
function isWrapperCallbackApp(context: RuleContext, param: TSESTree.Identifier): boolean {
  const enclosing = enclosingCallOfParam(param);
  if (enclosing === undefined || enclosing.index !== 0) return false;
  const callee = unwrap(enclosing.call.callee);
  const name =
    callee.type === AST_NODE_TYPES.Identifier ? callee.name : callee.type === AST_NODE_TYPES.MemberExpression ? propertyName(callee) : undefined;
  return pbEslintSettings(context).transactionWrappers.some(
    (wrapper) => wrapper.name === name && enclosing.call.arguments[wrapper.callbackArg] === enclosing.fn,
  );
}

/** A parameter of the given role, or a const alias of one. */
function isParameterReceiver(context: RuleContext, node: TSESTree.Node, role: ReceiverRole, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 8 || expression.type !== AST_NODE_TYPES.Identifier) return false;
  const param = parameterOf(context, expression);
  if (param !== undefined) return parameterRole(context, param) === role || (role === "app" && isWrapperCallbackApp(context, param));
  const init = constInit(context, expression);
  return init !== undefined && isParameterReceiver(context, init, role, depth + 1);
}

/** The module and exported name of an imported function a call runs (renamed specifiers included). */
function importedCallee(context: RuleContext, call: TSESTree.CallExpression): { source: string; name: string } | undefined {
  const callee = unwrap(call.callee);
  if (callee.type !== AST_NODE_TYPES.Identifier) return undefined;
  const def = variableOf(context, callee)?.defs[0];
  if (def?.type !== "ImportBinding" || def.parent.type !== AST_NODE_TYPES.ImportDeclaration) return undefined;
  const specifier = def.node;
  if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) return undefined;
  const name = specifier.imported.type === AST_NODE_TYPES.Identifier ? specifier.imported.name : specifier.imported.value;
  return { source: String(def.parent.source.value), name };
}

/** The pb-query adapter a factory call of pb-query/jsvm or pb-query/sdk creates. */
function adapterFactory(context: RuleContext, call: TSESTree.CallExpression): PbQueryAdapter | undefined {
  const callee = importedCallee(context, call);
  return callee === undefined ? undefined : PB_QUERY_FACTORIES[callee.source]?.[callee.name];
}

function isContextType(context: RuleContext, binding: TSESTree.Identifier | TSESTree.ObjectPattern): boolean {
  return (typeNames(context, binding) ?? []).some(({ name, file }) => name === "JsvmContext" && PB_QUERY_DECLARATION.test(file));
}

/** A createContext() call of pb-query/jsvm, a const alias of one, or a parameter typed with the pb-query JsvmContext. */
function isPbQueryContext(context: RuleContext, node: TSESTree.Node, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 8) return false;
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    const callee = importedCallee(context, expression);
    return callee?.source === "pb-query/jsvm" && callee.name === "createContext";
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) return false;
  const param = parameterOf(context, expression);
  if (param !== undefined) return isContextType(context, param);
  const init = constInit(context, expression);
  return init !== undefined && isPbQueryContext(context, init, depth + 1);
}

function contextAdapter(property: string | undefined): PbQueryAdapter | undefined {
  if (property === "db") return "dbx";
  return property === "records" ? "jsvmRecords" : undefined;
}

/** The adapter that destructuring a context binds to this identifier, in a const declaration or a parameter: ({ db: sql }: JsvmContext) => ... */
function destructuredAdapter(context: RuleContext, identifier: TSESTree.Identifier): PbQueryAdapter | undefined {
  const variable = variableOf(context, identifier);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def === undefined) return undefined;
  if (def.type !== "Parameter" && (def.type !== "Variable" || def.node.parent.kind !== "const")) return undefined;
  const property = def.name.parent;
  if (property?.type !== AST_NODE_TYPES.Property || property.parent.type !== AST_NODE_TYPES.ObjectPattern) return undefined;
  const key = property.computed || property.key.type !== AST_NODE_TYPES.Identifier ? property.key : property.key.name;
  const adapter = contextAdapter(typeof key === "string" ? key : key.type === AST_NODE_TYPES.Literal ? String(key.value) : undefined);
  if (adapter === undefined) return undefined;
  const pattern = property.parent;
  const isContext = def.type === "Variable" && def.node.id === pattern && def.node.init !== null && isPbQueryContext(context, def.node.init);
  return isContext || isContextType(context, pattern) ? adapter : undefined;
}

/** An adapter itself, without a method chain: a factory call, db or records of a context, or a const alias of one. */
function adapterObject(context: RuleContext, node: TSESTree.Node, depth = 0): PbQueryAdapter | undefined {
  const expression = unwrap(node);
  if (depth > 8) return undefined;
  if (expression.type === AST_NODE_TYPES.CallExpression) return adapterFactory(context, expression);
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    const adapter = contextAdapter(propertyName(expression));
    return adapter !== undefined && isPbQueryContext(context, expression.object) ? adapter : undefined;
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) return undefined;
  const init = constInit(context, expression);
  return init === undefined ? destructuredAdapter(context, expression) : adapterObject(context, init, depth + 1);
}

/** A context or an adapter of pb-query/jsvm, not a query built from one. */
export function isPbQueryJsvmObject(context: RuleContext, node: TSESTree.Node): boolean {
  if (isPbQueryContext(context, node)) return true;
  const adapter = adapterObject(context, node);
  return adapter !== undefined && adapter !== "sdkRecords";
}

/** The adapter behind an adapter object, a method chain on it, or a const alias of either. */
function pbQueryAdapter(context: RuleContext, node: TSESTree.Node, depth = 0): PbQueryAdapter | undefined {
  const expression = unwrap(node);
  if (depth > 32) return undefined;
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrap(expression.callee);
    if (callee.type === AST_NODE_TYPES.MemberExpression) return pbQueryAdapter(context, callee.object, depth + 1);
  }
  const init = expression.type === AST_NODE_TYPES.Identifier ? constInit(context, expression) : undefined;
  return init === undefined ? adapterObject(context, expression) : pbQueryAdapter(context, init, depth + 1);
}

/** Does this receiver continue a pb-query query that was built outside the function? A query keeps the app it was built from. */
export function isQueryBuiltOutside(context: RuleContext, receiver: TSESTree.Node, fn: TSESTree.FunctionLike): boolean {
  let current: TSESTree.Node | undefined = receiver;
  for (let depth = 0; current !== undefined && depth < 32; depth++) {
    const expression = unwrap(current);
    if (expression.type === AST_NODE_TYPES.CallExpression) {
      const callee = unwrap(expression.callee);
      current = callee.type === AST_NODE_TYPES.MemberExpression ? callee.object : undefined;
      continue;
    }
    if (expression.type !== AST_NODE_TYPES.Identifier || isPbQueryJsvmObject(context, expression)) return false;
    const declared = variableOf(context, expression)?.defs[0]?.name.range[0];
    if (declared === undefined) return false;
    if (declared < fn.range[0] || declared > fn.range[1]) return true;
    current = constInit(context, expression);
  }
  return false;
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
  if (isParameterReceiver(context, expression, "db")) return true;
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
  if (isParameterReceiver(context, receiver, "dbx")) return { kind: "dbx", method, node };
  const adapter = pbQueryAdapter(context, receiver);
  if (adapter !== undefined) return { kind: "pbQuery", adapter, method, node };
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

/**
 * Arguments of an identified call that PocketBase parses as filter or SQL text; `identifier` marks the select/orderBy/
 * groupBy sinks whose text names columns or expressions.
 */
export function queryTextArguments(call: ApiCall): { node: TSESTree.Node; target: QueryTarget; identifier: boolean }[] {
  const args = call.node.arguments;
  const found: { node: TSESTree.Node | undefined; target: QueryTarget; identifier?: boolean }[] = [];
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
      if (DB_IDENTIFIER_METHODS.has(call.method)) found.push(...args.map((node) => ({ node, target: "sql" as const, identifier: true })));
      break;
  }
  return found.flatMap(({ node, target, identifier = false }) => (node === undefined ? [] : [{ node, target, identifier }]));
}

/** True for `pb.filter(...)` on a real SDK client. */
export function isSdkFilterCall(context: RuleContext, node: TSESTree.Node): boolean {
  const expression = unwrap(node);
  if (expression.type !== AST_NODE_TYPES.CallExpression) return false;
  const call = identifyApiCall(expression, context);
  return call?.kind === "sdk" && call.method === "filter";
}

export { constInit, unwrap };
