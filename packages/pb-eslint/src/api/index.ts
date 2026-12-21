import { ASTUtils, AST_NODE_TYPES, ESLintUtils, type TSESLint, type TSESTree } from "@typescript-eslint/utils";

/**
 * The single place that decides whether a node is a real PocketBase SDK, JSVM or dbx call (DEC-013).
 * Tracking is syntactic and file-local: const bindings, aliases, destructuring and handler/transaction parameters are
 * followed, while values passed through other functions, mutable variables or other modules are not.
 */

export type RuleContext = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

export type QueryTarget = "filter" | "sql";

/** pb-query adapters: what the factories of pb-query/jsvm (the two of createContext included) and of pb-query/sdk create. */
export type PbQueryAdapter =
  | "dbx"
  | "jsvmRecords"
  | "recordSql"
  | "schemaSql"
  | "authRecords"
  | "jsvmCollections"
  | "unsafeRecords"
  | "sdkRecords"
  | "sdkAuth"
  | "sdkBatch"
  | "sdkFiles"
  | "sdkRealtime"
  | "sdkCollections";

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
  /** Local bundles whose exports re-expose pb-query factories: a require path whose static tail ends with `require` maps each listed export to the pb-query export it is. */
  modules: readonly { require: string; exports: Record<string, { source: "pb-query/jsvm" | "pb-query/sdk"; name: string }> }[];
}

type ReceiverRole = "app" | "dbx" | "db";

/** pb-query/jsvm type names per receiver role, matched only when declared inside a pb-query package directory. */
const PB_QUERY_TYPES: Record<ReceiverRole, readonly string[]> = {
  app: ["JsvmApp", "JsvmDbApp", "JsvmRecordsApp", "JsvmRecordSqlApp", "JsvmAuthRecordsApp", "JsvmCollectionsApp", "JsvmUnsafeRecordsApp"],
  dbx: ["JsvmDbx"],
  db: ["JsvmDb"],
};
/** Declaration files of the pb-query package: its published dist or its workspace sources. */
const PB_QUERY_DECLARATION = /[\\/]pb-query[\\/](?:dist|src)[\\/]/;
/** Declaration files of the pb-query adapters, which tell createRecords of pb-query/jsvm and of pb-query/sdk apart. */
const PB_QUERY_ADAPTER_DECLARATION = /[\\/]pb-query[\\/](?:dist|src)[\\/](?:adapters[\\/])?(jsvm|sdk)[\\/.]/;
const PB_QUERY_FACTORIES: Record<string, Record<string, PbQueryAdapter>> = {
  "pb-query/jsvm": {
    createDbx: "dbx",
    createRecords: "jsvmRecords",
    createRecordSql: "recordSql",
    createSchemaSql: "schemaSql",
    createAuthRecords: "authRecords",
    createCollections: "jsvmCollections",
    createUnsafeRecords: "unsafeRecords",
  },
  "pb-query/sdk": {
    createRecords: "sdkRecords",
    createAuth: "sdkAuth",
    createBatch: "sdkBatch",
    createFiles: "sdkFiles",
    createRealtime: "sdkRealtime",
    createCollections: "sdkCollections",
  },
};
/** The adapters that talk to the Record API instead of an app. */
const SDK_ADAPTERS: ReadonlySet<PbQueryAdapter> = new Set(Object.values(PB_QUERY_FACTORIES["pb-query/sdk"] ?? {}));

/** pb-query adapter terminals that read rows: select, values, compound and RETURNING fetches, records and record SQL reads, createSchemaSql fetch. */
const PB_QUERY_READS: ReadonlySet<string> = new Set(["fetch", "fetchFirst", "fetchOne", "fetchAll", "fetchPage", "getOne"]);
/** The finders of createRecords of pb-query/jsvm, on the adapter or after select(). */
const PB_QUERY_FINDERS = [
  "findById",
  "findByIds",
  "findAll",
  "findFirstByData",
  "findFirstByFilter",
  "findByFilter",
  "count",
  "findByViewFile",
  "findByEmail",
  "findByToken",
] as const;
/** The terminals that run a pb-query query on the app it was built from; building on it, compile() and .query do not. */
export const PB_QUERY_RUNS: ReadonlySet<string> = new Set(["fetch", "fetchFirst", "fetchOne", "fetchAll", "fetchPage", "execute", ...PB_QUERY_FINDERS]);

const RECORD_WRITES = ["create", "update", "delete"];
/** The other reads and writes of each adapter. A method in neither list runs nothing or only changes the Record it is given. */
const PB_QUERY_TERMINALS: Record<PbQueryAdapter, { reads: ReadonlySet<string>; writes: ReadonlySet<string> }> = {
  dbx: { reads: new Set(), writes: new Set(["execute"]) },
  jsvmRecords: { reads: new Set([...PB_QUERY_FINDERS, "canAccess"]), writes: new Set([...RECORD_WRITES, "save"]) },
  recordSql: { reads: new Set(), writes: new Set(RECORD_WRITES) },
  schemaSql: { reads: new Set(), writes: new Set(["execute"]) },
  authRecords: {
    reads: new Set([
      ...["ExternalAuths", "MFAs", "OTPs", "AuthOrigins"].flatMap((model) => [`findAll${model}ByRecord`, `findAll${model}ByCollection`]),
      "findFirstExternalAuthByExpr",
      "findMFAById",
      "findOTPById",
      "findAuthOriginById",
      "findAuthOriginByRecordAndFingerprint",
    ]),
    writes: new Set([
      "deleteAllExternalAuthsByRecord",
      "deleteAllMFAsByRecord",
      "deleteAllOTPsByRecord",
      "deleteAllAuthOriginsByRecord",
      "deleteExpiredMFAs",
      "deleteExpiredOTPs",
    ]),
  },
  jsvmCollections: { reads: new Set(["get", "rules"]), writes: new Set() },
  unsafeRecords: { reads: new Set(), writes: new Set(["saveNoValidate", "truncate"]) },
  sdkRecords: { reads: new Set(["getFirstListItem"]), writes: new Set([...RECORD_WRITES, "deleteWithResult"]) },
  sdkAuth: {
    reads: new Set(["listAuthMethods", "listExternalAuths"]),
    writes: new Set([
      "authWithPassword",
      "authWithOTP",
      "authWithOAuth2",
      "authWithOAuth2Code",
      "authRefresh",
      "requestOTP",
      "requestPasswordReset",
      "confirmPasswordReset",
      "requestVerification",
      "confirmVerification",
      "requestEmailChange",
      "confirmEmailChange",
      "unlinkExternalAuth",
      "impersonate",
    ]),
  },
  // Its create, update, upsert and delete only queue an item.
  sdkBatch: { reads: new Set(), writes: new Set(["send"]) },
  sdkFiles: { reads: new Set(["token"]), writes: new Set() },
  sdkRealtime: { reads: new Set(["subscribe"]), writes: new Set(["unsubscribe"]) },
  sdkCollections: { reads: new Set(["get", "rules", "getFirstListItem"]), writes: new Set() },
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

/** The static name of a member: a.b, a["b"] or a[`b`]. */
export function propertyName(member: TSESTree.MemberExpression): string | undefined {
  const { property } = member;
  if (!member.computed && property.type === AST_NODE_TYPES.Identifier) return property.name;
  if (property.type === AST_NODE_TYPES.Literal && typeof property.value === "string") return property.value;
  if (property.type === AST_NODE_TYPES.TemplateLiteral && property.expressions.length === 0) return property.quasis[0]?.value.cooked ?? undefined;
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
    modules: moduleEntries(raw.modules),
  };
}

function isPbQueryExport(value: unknown): value is { source: "pb-query/jsvm" | "pb-query/sdk"; name: string } {
  if (typeof value !== "object" || value === null) return false;
  const { source, name } = value as { source?: unknown; name?: unknown };
  return (source === "pb-query/jsvm" || source === "pb-query/sdk") && typeof name === "string";
}

/** Valid `modules` entries; an export mapped to anything but a { source, name } pair of pb-query is dropped. */
function moduleEntries(value: unknown): PbEslintSettings["modules"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { require: path, exports } = entry as { require?: unknown; exports?: unknown };
    if (typeof path !== "string" || path === "" || typeof exports !== "object" || exports === null) return [];
    return [{ require: path, exports: Object.fromEntries(Object.entries(exports).filter(([, target]) => isPbQueryExport(target))) }];
  });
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

/** The static text at the end of a require path: a string, the last part of a template literal or the right side of a concatenation. */
function staticTail(node: TSESTree.Node): string | undefined {
  const path = unwrap(node);
  if (path.type === AST_NODE_TYPES.Literal) return typeof path.value === "string" ? path.value : undefined;
  if (path.type === AST_NODE_TYPES.TemplateLiteral) return path.quasis.at(-1)?.value.cooked ?? undefined;
  if (path.type === AST_NODE_TYPES.BinaryExpression && path.operator === "+") return staticTail(path.right);
  return undefined;
}

/** Where a module object comes from: the source of a namespace import or literal require, and the path argument of a require. */
type ModuleOrigin = { source?: string; path?: TSESTree.Node };

/** A module object: a global require(...) call, a namespace import, or a const alias of one. */
function moduleOf(context: RuleContext, node: TSESTree.Node, depth = 0): ModuleOrigin | undefined {
  const expression = unwrap(node);
  if (depth > 8) return undefined;
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    const path = expression.arguments[0];
    if (expression.callee.type !== AST_NODE_TYPES.Identifier || !isGlobalReference(context, expression.callee, "require") || path === undefined) return undefined;
    return path.type === AST_NODE_TYPES.Literal && typeof path.value === "string" ? { source: path.value, path } : { path };
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) return undefined;
  const def = variableOf(context, expression)?.defs[0];
  if (def?.type === "ImportBinding") {
    const namespace = def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier && def.parent.type === AST_NODE_TYPES.ImportDeclaration;
    return namespace ? { source: String(def.parent.source.value) } : undefined;
  }
  const init = constInit(context, expression);
  return init === undefined ? undefined : moduleOf(context, init, depth + 1);
}

/** The pb-query export the TypeScript type of a callee is declared as, by the adapter declaration file it comes from. */
function typedExport(context: RuleContext, callee: TSESTree.Node): { source: string; name: string } | undefined {
  if (!context.sourceCode.parserServices?.program) return undefined;
  const symbol = ESLintUtils.getParserServices(context).getTypeAtLocation(callee).getSymbol();
  const file = symbol?.declarations?.[0]?.getSourceFile().fileName ?? "";
  const module = PB_QUERY_ADAPTER_DECLARATION.exec(file)?.[1];
  return symbol === undefined || module === undefined ? undefined : { source: `pb-query/${module}`, name: symbol.getName() };
}

/**
 * The pb-query export that `name` of a module is: an export of pb-query/jsvm or pb-query/sdk itself, of a local bundle
 * listed in the `modules` settings by the static tail of its require path, or, with type information, whatever the
 * callee's type is declared as in pb-query.
 */
function exportOf(context: RuleContext, origin: ModuleOrigin, name: string, callee: TSESTree.Node): { source: string; name: string } | undefined {
  if (origin.source !== undefined && origin.source in PB_QUERY_FACTORIES) return { source: origin.source, name };
  const tail = origin.path === undefined ? undefined : staticTail(origin.path);
  const entry = tail === undefined ? undefined : pbEslintSettings(context).modules.find((module) => tail.endsWith(module.require));
  if (entry !== undefined) return Object.hasOwn(entry.exports, name) ? entry.exports[name] : undefined;
  return typedExport(context, callee);
}

function propertyKey(property: TSESTree.Property): string | undefined {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) return property.key.name;
  return property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === "string" ? property.key.value : undefined;
}

/**
 * The module and exported name of the function a callee runs: an import specifier (renamed included), a member of a
 * module object (`q.createDbx`, `require("pb-query/jsvm").createContext`), a property destructured from one
 * (`const { createContext: make } = require(...)`) or a const alias of these. let/var bindings, shadowed require and
 * unverified local modules give undefined.
 */
function calleeExport(context: RuleContext, node: TSESTree.Node, depth = 0): { source: string; name: string } | undefined {
  const callee = unwrap(node);
  if (depth > 8) return undefined;
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    const name = propertyName(callee);
    const origin = name === undefined ? undefined : moduleOf(context, callee.object);
    return origin === undefined || name === undefined ? undefined : exportOf(context, origin, name, callee);
  }
  if (callee.type !== AST_NODE_TYPES.Identifier) return undefined;
  const variable = variableOf(context, callee);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def === undefined) return undefined;
  if (def.type === "ImportBinding") {
    const specifier = def.node;
    if (specifier.type !== AST_NODE_TYPES.ImportSpecifier || def.parent.type !== AST_NODE_TYPES.ImportDeclaration) return undefined;
    const name = specifier.imported.type === AST_NODE_TYPES.Identifier ? specifier.imported.name : specifier.imported.value;
    return exportOf(context, { source: String(def.parent.source.value) }, name, callee);
  }
  if (def.type !== "Variable" || def.node.parent.kind !== "const" || def.node.init === null) return undefined;
  if (def.node.id.type === AST_NODE_TYPES.Identifier) return calleeExport(context, def.node.init, depth + 1);
  const property = def.name.parent;
  if (property?.type !== AST_NODE_TYPES.Property || property.parent !== def.node.id || property.value !== def.name) return undefined;
  const key = propertyKey(property);
  const origin = key === undefined ? undefined : moduleOf(context, def.node.init);
  return origin === undefined || key === undefined ? undefined : exportOf(context, origin, key, callee);
}

/** The module and exported name of the function a call runs. */
function importedCallee(context: RuleContext, call: TSESTree.CallExpression): { source: string; name: string } | undefined {
  return calleeExport(context, call.callee);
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
  return adapter !== undefined && !SDK_ADAPTERS.has(adapter);
}

/**
 * A `let` that only ever holds a batch: every value is a createBatch() call or the binding itself, with any steps after it.
 * A batch that is filled in a loop needs such a binding, because each step returns a new batch.
 */
function isBatchBinding(context: RuleContext, identifier: TSESTree.Identifier): boolean {
  const variable = variableOf(context, identifier);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def?.type !== "Variable" || def.node.parent.kind !== "let") return false;
  if (def.node.id.type !== AST_NODE_TYPES.Identifier || def.node.init === null) return false;
  const holdsBatch = (value: TSESTree.Node): boolean => {
    const expression = unwrap(value);
    if (expression.type === AST_NODE_TYPES.Identifier) return variableOf(context, expression) === variable;
    if (expression.type !== AST_NODE_TYPES.CallExpression) return false;
    if (adapterFactory(context, expression) === "sdkBatch") return true;
    const callee = unwrap(expression.callee);
    return callee.type === AST_NODE_TYPES.MemberExpression && holdsBatch(callee.object);
  };
  return variable.references.every((reference) => !reference.isWrite() || (reference.writeExpr != null && holdsBatch(reference.writeExpr)));
}

/** The adapter behind an adapter object, a method chain on it, or a const alias of either. */
function pbQueryAdapter(context: RuleContext, node: TSESTree.Node, depth = 0): PbQueryAdapter | undefined {
  const expression = unwrap(node);
  if (depth > 32) return undefined;
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    const factory = adapterFactory(context, expression);
    if (factory !== undefined) return factory;
    const callee = unwrap(expression.callee);
    if (callee.type === AST_NODE_TYPES.MemberExpression) return pbQueryAdapter(context, callee.object, depth + 1);
  }
  const init = expression.type === AST_NODE_TYPES.Identifier ? constInit(context, expression) : undefined;
  if (init !== undefined) return pbQueryAdapter(context, init, depth + 1);
  if (expression.type === AST_NODE_TYPES.Identifier && isBatchBinding(context, expression)) return "sdkBatch";
  return adapterObject(context, expression);
}

/** The app a value runs on, relative to the innermost runInTransaction callback around it. */
export type AppProvenance = "tx" | "outer" | "unknown";

/**
 * What a value is bound to: its app, whether it is an app, a pb-query context or adapter, or something else (a builder,
 * a function), and whether the outer app reached it through a reference inside the callback that the transaction rule
 * reports by itself (an app or adapter declared outside it), so a run of it needs no second report.
 */
export interface AppOrigin {
  app: AppProvenance;
  kind: "app" | "adapter" | "other";
  reported: boolean;
}

/** Parameters bound to the arguments of the helper call being followed. */
type Bindings = ReadonlyMap<TSESLint.Scope.Variable, { node: TSESTree.Node; bindings: Bindings }>;

interface Trace {
  context: RuleContext;
  callback: TSESTree.FunctionLike | undefined;
  seen: Set<TSESTree.Node>;
}

const UNKNOWN: AppOrigin = { app: "unknown", kind: "other", reported: false };

/** The callback of the innermost runInTransaction call around a node. */
export function transactionCallback(context: RuleContext, node: TSESTree.Node): TSESTree.FunctionLike | undefined {
  // ESLint sets the parent of Program to null, which the types leave out.
  for (let current = node.parent; current; current = current.parent) {
    if (current.type !== AST_NODE_TYPES.ArrowFunctionExpression && current.type !== AST_NODE_TYPES.FunctionExpression) continue;
    const call = current.parent;
    if (call.type === AST_NODE_TYPES.CallExpression && call.arguments[0] === current && transactionCall(context, call) !== undefined) return current;
  }
  return undefined;
}

const within = (outer: TSESTree.Node, node: TSESTree.Node) => node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1];

/** One origin for several values that can reach the same use: the shared one, or unknown when they differ. */
function combine(origins: readonly AppOrigin[]): AppOrigin {
  const first = origins[0];
  if (first === undefined) return UNKNOWN;
  return {
    app: origins.every((origin) => origin.app === first.app) ? first.app : "unknown",
    kind: origins.every((origin) => origin.kind === first.kind) ? first.kind : "other",
    reported: origins.every((origin) => origin.reported),
  };
}

/** Is this parameter the transaction app of a runInTransaction callback or of a configured transaction wrapper's callback? */
function isTransactionParam(context: RuleContext, param: TSESTree.Identifier): boolean {
  const enclosing = enclosingCallOfParam(param);
  if (enclosing === undefined || enclosing.index !== 0) return false;
  return (enclosing.call.arguments[0] === enclosing.fn && transactionCall(context, enclosing.call) !== undefined) || isWrapperCallbackApp(context, param);
}

/** The variable naming a same-file function: a function declaration or a const bound to a function expression. */
function functionVariable(context: RuleContext, fn: TSESTree.Node): TSESLint.Scope.Variable | undefined {
  if (fn.type === AST_NODE_TYPES.FunctionDeclaration) return context.sourceCode.getDeclaredVariables(fn).find((variable) => variable.defs[0]?.type === "FunctionName");
  const declarator = fn.parent;
  if (declarator?.type !== AST_NODE_TYPES.VariableDeclarator || declarator.init !== fn || declarator.parent.kind !== "const") return undefined;
  return declarator.id.type === AST_NODE_TYPES.Identifier ? context.sourceCode.getDeclaredVariables(declarator)[0] : undefined;
}

/** Every call of a same-file function, or undefined when it has none or escapes as a value. */
function callSites(context: RuleContext, fn: TSESTree.Node): TSESTree.CallExpression[] | undefined {
  const variable = functionVariable(context, fn);
  if (variable === undefined) return undefined;
  const calls: TSESTree.CallExpression[] = [];
  for (const reference of variable.references) {
    if (reference.init === true) continue;
    const call = reference.identifier.parent;
    if (call?.type !== AST_NODE_TYPES.CallExpression || call.callee !== reference.identifier) return undefined;
    calls.push(call);
  }
  return calls.length === 0 ? undefined : calls;
}

/** The same-file function a callee names. */
function calledFunction(context: RuleContext, callee: TSESTree.Identifier): TSESTree.FunctionLike | undefined {
  const variable = variableOf(context, callee);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def === undefined) return undefined;
  if (def.type === "FunctionName" && def.node.type === AST_NODE_TYPES.FunctionDeclaration) return def.node;
  const init = constInit(context, callee);
  return init?.type === AST_NODE_TYPES.ArrowFunctionExpression || init?.type === AST_NODE_TYPES.FunctionExpression ? init : undefined;
}

/** The values a function returns (undefined for a bare return), not counting nested functions. */
function returnedValues(context: RuleContext, fn: TSESTree.FunctionLike): (TSESTree.Node | undefined)[] {
  if (fn.body === null || fn.body === undefined) return [];
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) return [fn.body];
  const values: (TSESTree.Node | undefined)[] = [];
  const visit = (node: TSESTree.Node) => {
    if (node.type === AST_NODE_TYPES.ReturnStatement) values.push(node.argument ?? undefined);
    if (node !== fn.body && (node.type === AST_NODE_TYPES.FunctionDeclaration || node.type === AST_NODE_TYPES.FunctionExpression || node.type === AST_NODE_TYPES.ArrowFunctionExpression)) return;
    for (const key of context.sourceCode.visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (typeof item === "object" && item !== null && typeof (item as { type?: unknown }).type === "string") visit(item as TSESTree.Node);
      }
    }
  };
  visit(fn.body);
  return values;
}

const LOOPS = new Set<string>([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

const isFunctionNode = (node: TSESTree.Node) =>
  node.type === AST_NODE_TYPES.ArrowFunctionExpression || node.type === AST_NODE_TYPES.FunctionExpression || node.type === AST_NODE_TYPES.FunctionDeclaration;

/** The function around a node, or undefined at program level. */
function functionAround(node: TSESTree.Node): TSESTree.Node | undefined {
  for (let current = node.parent; current; current = current.parent) if (isFunctionNode(current)) return current;
  return undefined;
}

/** The innermost loop around a node inside its own function, or undefined. */
function loopAround(node: TSESTree.Node): TSESTree.Node | undefined {
  for (let current = node.parent; current && !isFunctionNode(current); current = current.parent) if (LOOPS.has(current.type)) return current;
  return undefined;
}

/** Does this write run on every path to a use in the same function: its statement sits unconditionally in a block that contains the use? */
function dominatesUse(write: TSESTree.Node, use: TSESTree.Node): boolean {
  for (let parent = write.parent; parent; parent = parent.parent) {
    if (parent.type === AST_NODE_TYPES.BlockStatement || parent.type === AST_NODE_TYPES.Program) return within(parent, use);
    const straight =
      parent.type === AST_NODE_TYPES.AssignmentExpression ||
      parent.type === AST_NODE_TYPES.AwaitExpression ||
      parent.type === AST_NODE_TYPES.ExpressionStatement ||
      parent.type === AST_NODE_TYPES.VariableDeclarator ||
      parent.type === AST_NODE_TYPES.VariableDeclaration;
    if (!straight) return false;
  }
  return false;
}

/** Does this node run on every call of its function: is it straight-line code of the function's own body? */
function alwaysRunsIn(node: TSESTree.Node, fn: TSESTree.Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent === fn) return true;
    if (parent.type === AST_NODE_TYPES.BlockStatement) return parent.parent === fn;
    const straight =
      parent.type === AST_NODE_TYPES.AssignmentExpression ||
      parent.type === AST_NODE_TYPES.AwaitExpression ||
      parent.type === AST_NODE_TYPES.ExpressionStatement ||
      parent.type === AST_NODE_TYPES.VariableDeclarator ||
      parent.type === AST_NODE_TYPES.VariableDeclaration;
    if (!straight) return false;
  }
  return false;
}

/** The calls of a same-file function by name that run in this node's own code, not in a function nested in it. */
function callsIn(root: TSESTree.Node, context: RuleContext): { call: TSESTree.CallExpression; callee: TSESTree.FunctionLike }[] {
  const found: { call: TSESTree.CallExpression; callee: TSESTree.FunctionLike }[] = [];
  const visit = (node: TSESTree.Node) => {
    if (node !== root && isFunctionNode(node)) return;
    if (node.type === AST_NODE_TYPES.CallExpression && node.callee.type === AST_NODE_TYPES.Identifier) {
      const callee = calledFunction(context, node.callee);
      if (callee !== undefined) found.push({ call: node, callee });
    }
    for (const key of context.sourceCode.visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (typeof item === "object" && item !== null && typeof (item as { type?: unknown }).type === "string") visit(item as TSESTree.Node);
      }
    }
  };
  visit(root);
  return found;
}

const HELPER_DEPTH = 4;

/**
 * The values a same-file function writes to the binding when it runs, in source order, with whether each write runs on
 * every call of it; a nested helper it calls counts as its writes, every time it is called. Undefined when the nesting is
 * deeper than the cap or a helper is reached again while it is still running (recursion: it is on the current stack).
 * Every function visited is added to chain.
 */
function helperWrites(
  context: RuleContext,
  variable: TSESLint.Scope.Variable,
  fn: TSESTree.FunctionLike,
  chain: Set<TSESTree.Node>,
  stack: readonly TSESTree.Node[] = [],
): { value: TSESTree.Node; always: boolean }[] | undefined {
  if (stack.length > HELPER_DEPTH || stack.includes(fn)) return undefined;
  chain.add(fn);
  const path = [...stack, fn];
  const items: { pos: number; value: TSESTree.Node; always: boolean }[] = [];
  for (const reference of variable.references) {
    if (!reference.isWrite() || reference.writeExpr === null || reference.writeExpr === undefined || functionAround(reference.identifier) !== fn) continue;
    items.push({ pos: reference.identifier.range[0], value: reference.writeExpr, always: alwaysRunsIn(reference.identifier, fn) });
  }
  for (const { call, callee } of callsIn(fn, context)) {
    const nested = helperWrites(context, variable, callee, chain, path);
    if (nested === undefined) return undefined;
    const always = alwaysRunsIn(call, fn);
    for (const write of nested) items.push({ pos: call.range[0], value: write.value, always: always && write.always });
  }
  return items.sort((a, b) => a.pos - b.pos);
}

/**
 * Is every call of this same-file function made by the given function, by a function of the chain, or by another helper
 * that is itself only called from there? A function that is called from nowhere, escapes as a value or is called from
 * elsewhere can run at any time.
 */
function onlyCalledFrom(
  context: RuleContext,
  fn: TSESTree.Node,
  useFunction: TSESTree.Node | undefined,
  chain: ReadonlySet<TSESTree.Node>,
  seen: readonly TSESTree.Node[] = [],
): boolean {
  const sites = callSites(context, fn as TSESTree.FunctionLike);
  if (sites === undefined) return false;
  return sites.every((site) => {
    const caller = functionAround(site);
    if (caller === useFunction || (caller !== undefined && chain.has(caller))) return true;
    return caller !== undefined && !seen.includes(caller) && seen.length < HELPER_DEPTH && onlyCalledFrom(context, caller, useFunction, chain, [...seen, fn]);
  });
}

/**
 * The values a let/var binding is assigned (its initializer and plain `=` assignments) that can reach this use. A write
 * of the use's own function reaches it from the nearest write that always runs back to the use; a call of a same-file
 * helper that writes the binding counts as that write (its value replaces the earlier ones when the call and the
 * helper's write always run), and so do the writes of a helper called from nowhere else. Writes in the loop around the
 * use reach it, and so do writes of other functions, which can run at any time unless a write that always runs
 * precedes the use without a call after it. Undefined when another write can change the binding.
 */
function assignedValues(context: RuleContext, variable: TSESLint.Scope.Variable, use: TSESTree.Node): TSESTree.Node[] | undefined {
  const useFunction = functionAround(use);
  const loop = loopAround(use);
  const inLoop: TSESTree.Node[] = [];
  const outside: { value: TSESTree.Node; inFunction: boolean }[] = [];
  const events: { pos: number; values: TSESTree.Node[]; kills: boolean }[] = [];
  for (const reference of variable.references) {
    if (!reference.isWrite()) continue;
    const parent = reference.identifier.parent;
    const plain =
      reference.init === true
        ? parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id === reference.identifier
        : parent?.type === AST_NODE_TYPES.AssignmentExpression && parent.operator === "=" && parent.left === reference.identifier;
    if (!plain || reference.writeExpr === null || reference.writeExpr === undefined) return undefined;
    const value = reference.writeExpr;
    if (functionAround(reference.identifier) !== useFunction) outside.push({ value, inFunction: functionAround(reference.identifier) !== undefined });
    else if (loop !== undefined && within(loop, reference.identifier)) inLoop.push(value);
    else if (value.range[1] <= use.range[0]) events.push({ pos: value.range[1], values: [value], kills: dominatesUse(reference.identifier, use) });
  }
  // A helper called from this function only, and from nowhere else, writes the binding at its call.
  const covered = new Set<TSESTree.Node>();
  for (const { call, callee } of callsIn(useFunction ?? programOf(use), context)) {
    const chain = new Set<TSESTree.Node>();
    const items = helperWrites(context, variable, callee, chain);
    if (items === undefined || items.length === 0) continue;
    if (![...chain].every((fn) => onlyCalledFrom(context, fn, useFunction, chain))) continue;
    for (const item of items) covered.add(item.value);
    if (loop !== undefined && within(loop, call)) inLoop.push(...items.map((item) => item.value));
    else if (call.range[1] <= use.range[0]) {
      const lastAlways = dominatesUse(call, use) ? items.map((item) => item.always).lastIndexOf(true) : -1;
      events.push({ pos: call.range[1], values: (lastAlways === -1 ? items : items.slice(lastAlways)).map((item) => item.value), kills: lastAlways !== -1 });
    }
  }
  events.sort((a, b) => b.pos - a.pos);
  const reaching: TSESTree.Node[] = [];
  let killedAt: number | undefined;
  for (const event of events) {
    reaching.push(...event.values);
    if (event.kills) {
      killedAt = event.pos;
      break;
    }
  }
  // Without an always-running write every write of another function reaches the use. With one, only a write inside a
  // function (a helper) can still run, during a call between that write and the use; a top-level write cannot.
  const helperCanRun = killedAt === undefined || callBetween(useFunction ?? programOf(use), killedAt, use.range[0]);
  const others = outside.filter((write) => !covered.has(write.value) && (killedAt === undefined || write.inFunction));
  return [...inLoop, ...reaching, ...(helperCanRun ? others.map((write) => write.value) : [])];
}

function programOf(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (current.parent) current = current.parent;
  return current;
}

/** Does a call, `new` or tagged template of this node's subtree finish running between the two source offsets? */
function callBetween(root: TSESTree.Node, from: number, to: number): boolean {
  if (root.range[1] <= from || root.range[0] >= to) return false;
  if (
    (root.type === AST_NODE_TYPES.CallExpression || root.type === AST_NODE_TYPES.NewExpression || root.type === AST_NODE_TYPES.TaggedTemplateExpression) &&
    root.range[0] >= from &&
    root.range[1] <= to
  ) {
    return true;
  }
  for (const [key, child] of Object.entries(root)) {
    if (key === "parent") continue;
    for (const item of Array.isArray(child) ? child : [child]) {
      if (typeof item === "object" && item !== null && typeof (item as { type?: unknown }).type === "string" && callBetween(item as TSESTree.Node, from, to)) return true;
    }
  }
  return false;
}

function traceParameter(trace: Trace, identifier: TSESTree.Identifier, def: TSESLint.Scope.Definition): AppOrigin {
  if (def.name.type !== AST_NODE_TYPES.Identifier) return UNKNOWN;
  if (isTransactionParam(trace.context, def.name)) return { app: "tx", kind: "app", reported: false };
  const fn = def.node as TSESTree.FunctionLike;
  const index = fn.params.findIndex((param) => within(param, def.name));
  const direct = fn.params[index] === def.name;
  const calls = index === -1 ? undefined : callSites(trace.context, fn);
  if (calls !== undefined) {
    const origins = calls.map((call) => {
      const arg = call.arguments[index];
      return arg === undefined ? UNKNOWN : traceValue(trace, arg, new Map());
    });
    const origin = combine(origins);
    return direct ? origin : { ...origin, kind: origin.kind === "adapter" ? "adapter" : "other" };
  }
  if (isAppReceiver(trace.context, identifier)) {
    const outside = trace.callback !== undefined && !within(trace.callback, def.name);
    return { app: outside ? "outer" : "unknown", kind: "app", reported: false };
  }
  return UNKNOWN;
}

function traceBinding(trace: Trace, identifier: TSESTree.Identifier, variable: TSESLint.Scope.Variable): AppOrigin {
  const def = variable.defs[0];
  if (def === undefined || variable.defs.length !== 1) return UNKNOWN;
  if (def.type === "Parameter") return traceParameter(trace, identifier, def);
  if (def.type !== "Variable") return UNKNOWN;
  const declarator = def.node;
  if (declarator.parent.kind !== "const") {
    const values = declarator.id.type === AST_NODE_TYPES.Identifier ? assignedValues(trace.context, variable, identifier) : undefined;
    return values === undefined ? UNKNOWN : combine(values.map((value) => traceValue(trace, value, new Map())));
  }
  if (declarator.init === null) return UNKNOWN;
  if (declarator.id.type === AST_NODE_TYPES.Identifier) return traceValue(trace, declarator.init, new Map());
  // const { db, execute: run } = source: the property keeps the source's app; only db/records of a context stay adapters.
  const property = def.name.parent;
  if (property?.type !== AST_NODE_TYPES.Property || property.parent !== declarator.id) return UNKNOWN;
  const origin = traceValue(trace, declarator.init, new Map());
  return { ...origin, kind: origin.kind === "adapter" ? "adapter" : "other" };
}

function traceIdentifier(trace: Trace, identifier: TSESTree.Identifier, bindings: Bindings): AppOrigin {
  const inside = trace.callback !== undefined && within(trace.callback, identifier);
  if (isGlobalReference(trace.context, identifier, "$app")) return { app: "outer", kind: "app", reported: inside };
  const variable = variableOf(trace.context, identifier);
  if (variable === null || variable.defs.length === 0) return UNKNOWN;
  const bound = bindings.get(variable);
  if (bound !== undefined) return traceValue(trace, bound.node, bound.bindings);
  const declaredOutside = trace.callback !== undefined && !within(trace.callback, variable.defs[0]?.name ?? identifier);
  let origin = traceBinding(trace, identifier, variable);
  // A verified pb-query context or adapter that existed before the callback ran cannot be bound to its transaction app.
  if (origin.app === "unknown" && declaredOutside && isPbQueryJsvmObject(trace.context, identifier)) origin = { app: "outer", kind: "adapter", reported: false };
  const reportedHere = inside && declaredOutside && origin.app === "outer" && origin.kind !== "other";
  return reportedHere ? { ...origin, reported: true } : origin;
}

function traceValue(trace: Trace, node: TSESTree.Node, bindings: Bindings): AppOrigin {
  const expression = unwrap(node);
  if (trace.seen.has(expression) || trace.seen.size > 64) return UNKNOWN;
  trace.seen.add(expression);
  try {
    switch (expression.type) {
      case AST_NODE_TYPES.Identifier:
        return traceIdentifier(trace, expression, bindings);
      case AST_NODE_TYPES.ConditionalExpression:
        return combine([traceValue(trace, expression.consequent, bindings), traceValue(trace, expression.alternate, bindings)]);
      case AST_NODE_TYPES.LogicalExpression:
        return combine([traceValue(trace, expression.left, bindings), traceValue(trace, expression.right, bindings)]);
      case AST_NODE_TYPES.MemberExpression: {
        if (isAppReceiver(trace.context, expression)) {
          // e.app of a handler: inside the callback the rule judges it by position (e.app = txApp), so a run of it is not reported again.
          return { app: "outer", kind: "app", reported: trace.callback !== undefined && within(trace.callback, expression) };
        }
        const object = traceValue(trace, expression.object, bindings);
        const name = propertyName(expression);
        return { ...object, kind: object.kind === "adapter" && (name === "db" || name === "records") ? "adapter" : "other" };
      }
      case AST_NODE_TYPES.CallExpression:
        return traceCall(trace, expression, bindings);
      default:
        return UNKNOWN;
    }
  } finally {
    trace.seen.delete(expression);
  }
}

function traceCall(trace: Trace, call: TSESTree.CallExpression, bindings: Bindings): AppOrigin {
  const factory = adapterFactory(trace.context, call);
  const callee = importedCallee(trace.context, call);
  const isContext = callee?.source === "pb-query/jsvm" && callee.name === "createContext";
  if (factory !== undefined && SDK_ADAPTERS.has(factory)) return UNKNOWN;
  if (factory !== undefined || isContext) {
    const app = call.arguments[0];
    return app === undefined ? UNKNOWN : { ...traceValue(trace, app, bindings), kind: "adapter" };
  }
  const target = unwrap(call.callee);
  // A builder step keeps the app of the builder it is called on; the left member of a union decides where it runs.
  if (target.type === AST_NODE_TYPES.MemberExpression) return { ...traceValue(trace, target.object, bindings), kind: "other" };
  const fn = target.type === AST_NODE_TYPES.Identifier ? calledFunction(trace.context, target) : undefined;
  if (fn === undefined) return UNKNOWN;
  const inner = new Map(bindings);
  fn.params.forEach((param, i) => {
    const variable = param.type === AST_NODE_TYPES.Identifier ? trace.context.sourceCode.getDeclaredVariables(fn).find((v) => v.defs[0]?.name === param) : undefined;
    const arg = call.arguments[i];
    if (variable !== undefined && arg !== undefined) inner.set(variable, { node: arg, bindings });
  });
  return combine(returnedValues(trace.context, fn).map((value) => (value === undefined ? UNKNOWN : traceValue(trace, value, inner))));
}

/**
 * The app a value runs on and what it is, relative to the given runInTransaction callback: a Context, adapter or builder
 * takes the app it was created from, through const aliases, destructuring, same-file helper parameters and returns,
 * union left members, and let/var bindings whose every assigned value agrees. Anything else is unknown.
 */
export function appOrigin(context: RuleContext, node: TSESTree.Node, callback: TSESTree.FunctionLike | undefined): AppOrigin {
  return traceValue({ context, callback, seen: new Set() }, node, new Map());
}

/** The app a value runs on relative to the innermost runInTransaction callback around it: its txApp, another app, or unknown. */
export function appProvenance(context: RuleContext, node: TSESTree.Node): AppProvenance {
  return appOrigin(context, node, transactionCallback(context, node)).app;
}

/** The pb-query write a plain call runs when execute was taken off it: `const { execute: run } = remove` or `const run = remove.execute`. */
export function detachedExecute(context: RuleContext, call: TSESTree.CallExpression): TSESTree.Node | undefined {
  const callee = unwrap(call.callee);
  if (callee.type !== AST_NODE_TYPES.Identifier) return undefined;
  const variable = variableOf(context, callee);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def?.type !== "Variable" || def.node.parent.kind !== "const" || def.node.init === null) return undefined;
  const { id, init } = def.node;
  let query: TSESTree.Node | undefined;
  if (id.type === AST_NODE_TYPES.Identifier) {
    const member = unwrap(init);
    if (member.type === AST_NODE_TYPES.MemberExpression && propertyName(member) === "execute") query = member.object;
  } else {
    const property = def.name.parent;
    if (property?.type === AST_NODE_TYPES.Property && property.parent === id && propertyKey(property) === "execute") query = init;
  }
  if (query === undefined) return undefined;
  const adapter = pbQueryAdapter(context, query);
  return adapter === "dbx" || adapter === "schemaSql" ? query : undefined;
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
    case "pbQuery":
      if (call.adapter === "jsvmRecords" && call.method === "canAccess") found.push({ node: args[2], target: "filter" });
      if (call.adapter !== "sdkCollections") break;
      if (call.method === "getFirstListItem") found.push({ node: args[0], target: "filter" });
      if (call.method === "fetchPage") found.push({ node: optionsFilter(args[2]), target: "filter" });
      if (call.method === "fetchAll") found.push({ node: optionsFilter(args[0]), target: "filter" }, { node: optionsFilter(args[1]), target: "filter" });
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

type PbQueryCall = Extract<ApiCall, { kind: "pbQuery" }>;

/** Does this pb-query terminal read rows, or send a request that reads? */
export function isPbQueryRead(call: PbQueryCall): boolean {
  // expand(collection, records, relations) runs queries; expand(relation, options) only builds one.
  if (call.adapter === "jsvmRecords" && call.method === "expand") return call.node.arguments.length > 2;
  return PB_QUERY_READS.has(call.method) || PB_QUERY_TERMINALS[call.adapter].reads.has(call.method);
}

/** Does this pb-query terminal write, or send a request that changes something? */
export function isPbQueryWrite(call: PbQueryCall): boolean {
  return PB_QUERY_TERMINALS[call.adapter].writes.has(call.method);
}

export { constInit, unwrap };
