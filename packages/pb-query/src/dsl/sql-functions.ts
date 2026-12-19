import { PbQueryError } from "../ast/errors.js";
import { fnNode, isConditionArg, literalNode, scanKind, type ExprNode, type FnName } from "../ast/sql.js";
import type { ValueNode } from "../ast/nodes.js";
import type { SqlCondition } from "./conditions.js";
import type { SqlFieldOperand } from "./field.js";
import {
  aggregate,
  call,
  expr,
  isExprNode,
  operandNode,
  type AggregateExpr,
  type AggregateOptions,
  type AnyExpr,
  type ArgsLeft,
  type ArgsNullable,
  type ArgsTables,
  type CaseArg,
  type CaseKind,
  type CaseValue,
  type Derived,
  type ExprArg,
  type ExprInfo,
  type ExprLike,
  type ExprOf,
  type NumberArg,
  type ScanOf,
  type SqlExpr,
  type TextArg,
} from "./sql-expr.js";

// Nothing from sql-expr.js runs while this module loads: sql-expr.js spreads scalarFunctions and dataFunctions into fn.

/** A result that is never NULL, whatever its arguments are. */
export type NotNull<V, A extends readonly unknown[]> = ExprInfo<V, false, ArgsTables<A>, never>;
export type Constant<V> = SqlExpr<ExprInfo<V, false, never, never>>;
export type Numeric<X> = SqlExpr<Derived<number, [X]>>;
/** A math function that gives NULL outside its domain. */
export type Bounded<A extends readonly unknown[]> = SqlExpr<Derived<number, A, true>>;
export type ArgValue<A extends readonly unknown[]> = NonNullable<ExprOf<A[number]>["value"]>;
export type AllNullable<A extends readonly unknown[]> = false extends ExprOf<A[number]>["nullable"] ? false : true;

/** The values typeof() reports. */
export type SqliteType = "null" | "integer" | "real" | "text" | "blob";

export interface TrimFunction {
  <X extends TextArg>(value: X): SqlExpr<Derived<string, [X]>>;
  <X extends TextArg, C extends TextArg>(value: X, characters: C): SqlExpr<Derived<string, [X, C]>>;
}

export interface LogFunction {
  <X extends NumberArg>(value: X): Bounded<[X]>;
  <B extends NumberArg, X extends NumberArg>(base: B, value: X): Bounded<[B, X]>;
}

export interface LikeFunction {
  <P extends TextArg, X extends TextArg>(pattern: P, value: X): SqlExpr<Derived<boolean, [P, X]>>;
  <P extends TextArg, X extends TextArg, E extends TextArg>(pattern: P, value: X, escape: E): SqlExpr<Derived<boolean, [P, X, E]>>;
}

export interface UnhexFunction {
  <X extends TextArg>(value: X): SqlExpr<Derived<Uint8Array, [X], true>>;
  <X extends TextArg, I extends TextArg>(value: X, ignore: I): SqlExpr<Derived<Uint8Array, [X, I], true>>;
}

export type IfValues<A> = A extends readonly [SqlCondition<string>, infer W, ...infer R] ? W | IfValues<R> : A extends readonly [infer W] ? W : never;
export type IfTables<A> = A extends readonly [SqlCondition<infer X>, unknown, ...infer R] ? X | IfTables<R> : never;
export type IfHasElse<A> = A extends readonly [SqlCondition<string>, unknown, ...infer R] ? IfHasElse<R> : A extends readonly [unknown] ? true : false;
export type FirstValue<A> = A extends readonly [unknown, infer W, ...unknown[]] ? W : never;
/** Condition and value pairs with an optional last else value, every value of the first value's kind. */
export type IfShape<A, K extends string = CaseKind<FirstValue<A>>> = A extends readonly [SqlCondition<string>, infer W, ...infer R]
  ? [CaseKind<W>] extends [K]
    ? IfShape<R, K>
    : never
  : A extends readonly [infer W]
    ? [CaseKind<W>] extends [K]
      ? unknown
      : never
    : A extends readonly []
      ? unknown
      : never;
export type IfNullable<A> = IfHasElse<A> extends true ? (true extends ExprOf<IfValues<A>>["nullable"] ? true : false) : true;
export type IfResult<A> = SqlExpr<
  ExprInfo<CaseValue<IfValues<A>>, IfNullable<A>, IfTables<A> | ExprOf<IfValues<A>>["tables"], ExprOf<IfValues<A>>["left"]> & ScanOf<FirstValue<A>>
>;
export type IfArgs = readonly [SqlCondition<string>, CaseArg, ...(SqlCondition<string> | CaseArg)[]];

/** if(c1, v1, c2, v2, ..., else?) and iif(): the first value whose condition holds, else the else value or NULL. */
const branches =
  (name: "if" | "iif") =>
  (...args: readonly unknown[]): unknown => {
    if (args.length < 2) throw new PbQueryError(`fn.${name}() takes a condition and a value, then more pairs and an optional else value`);
    const nodes = args.map((arg, i) => (isConditionArg(name, i, args.length) ? (arg as SqlCondition).node : operandNode(arg)));
    const values = nodes.filter((_, i) => !isConditionArg(name, i, nodes.length)) as (ExprNode | ValueNode)[];
    const kind = scanKind(values[0] as ExprNode | ValueNode);
    for (const value of values) {
      if (scanKind(value) !== kind) throw new PbQueryError(`fn.${name}() values must all be ${kind} values, got ${scanKind(value)}`);
    }
    return expr(fnNode(name, nodes));
  };

const unary =
  (name: FnName) =>
  <X extends NumberArg>(value: X) =>
    call(name, [value]) as Numeric<X>;
const partial =
  (name: FnName) =>
  <X extends NumberArg>(value: X) =>
    call(name, [value]) as Bounded<[X]>;
const optional = (name: FnName) => (value: unknown, extra?: unknown) => call(name, extra === undefined ? [value] : [value, extra]);
const constant = <V>(name: FnName) => () => call(name, []) as Constant<V>;
const ifCall = branches("if");
const iifCall = branches("iif");

/**
 * The scalar, math and miscellaneous functions of the runtime list, merged into fn under the camelCase of their SQL name.
 * Each argument count is an overload; values bind as parameters.
 */
export const scalarFunctions = Object.freeze({
  trim: optional("trim") as TrimFunction,
  ltrim: optional("ltrim") as TrimFunction,
  rtrim: optional("rtrim") as TrimFunction,
  substring: <X extends TextArg, S extends NumberArg, L extends NumberArg = never>(value: X, start: S, length?: L) =>
    call("substring", length === undefined ? [value, start] : [value, start, length]) as SqlExpr<Derived<string, [X, S, L]>>,
  instr: <X extends TextArg, Y extends TextArg>(value: X, search: Y) => call("instr", [value, search]) as SqlExpr<Derived<number, [X, Y]>>,
  char: <const A extends readonly NumberArg[]>(...codes: A) => call("char", codes) as SqlExpr<NotNull<string, A>>,
  concat: <const A extends readonly [ExprArg, ...ExprArg[]]>(...values: A) => call("concat", values) as SqlExpr<NotNull<string, A>>,
  concatWs: <S extends TextArg, const A extends readonly [ExprArg, ...ExprArg[]]>(separator: S, ...values: A) =>
    call("concat_ws", [separator, ...values]) as SqlExpr<ExprInfo<string, ExprOf<S>["nullable"], ArgsTables<[S, ...A]>, ExprOf<S>["left"]>>,
  // NULL also from a conversion SQLite does not know, such as %j.
  format: <F extends TextArg, const A extends readonly ExprArg[]>(format: F, ...values: A) =>
    call("format", [format, ...values]) as SqlExpr<Derived<string, [F, ...A], true>>,
  printf: <F extends TextArg, const A extends readonly ExprArg[]>(format: F, ...values: A) =>
    call("printf", [format, ...values]) as SqlExpr<Derived<string, [F, ...A], true>>,
  glob: <P extends TextArg, X extends TextArg>(pattern: P, value: X) => call("glob", [pattern, value]) as SqlExpr<Derived<boolean, [P, X]>>,
  like: optionalLike as LikeFunction,
  hex: <X extends ExprArg>(value: X) => call("hex", [value]) as SqlExpr<NotNull<string, [X]>>,
  unhex: optional("unhex") as UnhexFunction,
  quote: <X extends ExprArg>(value: X) => call("quote", [value]) as SqlExpr<NotNull<string, [X]>>,
  typeof: <X extends ExprArg>(value: X) => call("typeof", [value]) as SqlExpr<NotNull<SqliteType, [X]>>,
  octetLength: <X extends ExprArg>(value: X) => call("octet_length", [value]) as SqlExpr<Derived<number, [X]>>,
  unicode: <X extends TextArg>(value: X) => call("unicode", [value]) as SqlExpr<Derived<number, [X], true>>,
  unistr: <X extends TextArg>(value: X) => call("unistr", [value]) as SqlExpr<Derived<string, [X]>>,
  unistrQuote: <X extends ExprArg>(value: X) => call("unistr_quote", [value]) as SqlExpr<NotNull<string, [X]>>,
  soundex: <X extends TextArg>(value: X) => call("soundex", [value]) as SqlExpr<NotNull<string, [X]>>,
  ifnull: <X extends AnyExpr, Y extends ExprArg>(value: X, fallback: Y) =>
    call("ifnull", [value, fallback]) as SqlExpr<
      ExprInfo<ArgValue<[X, Y]>, AllNullable<[X, Y]>, ArgsTables<[X, Y]>, AllNullable<[X, Y]> extends true ? ArgsLeft<[X, Y]> : never> & ScanOf<X>
    >,
  if: ifCall as <const A extends IfArgs>(...args: A & IfShape<A>) => IfResult<A>,
  iif: iifCall as <const A extends IfArgs>(...args: A & IfShape<A>) => IfResult<A>,
  max: <const A extends readonly [ExprArg, ExprArg, ...ExprArg[]]>(...values: A) =>
    call("max", values) as SqlExpr<ExprInfo<ArgValue<A>, ArgsNullable<A>, ArgsTables<A>, ArgsLeft<A>> & ScanOf<A[0]>>,
  min: <const A extends readonly [ExprArg, ExprArg, ...ExprArg[]]>(...values: A) =>
    call("min", values) as SqlExpr<ExprInfo<ArgValue<A>, ArgsNullable<A>, ArgsTables<A>, ArgsLeft<A>> & ScanOf<A[0]>>,
  likely: <X extends AnyExpr>(value: X) => call("likely", [value]) as SqlExpr<ExprOf<X>>,
  unlikely: <X extends AnyExpr>(value: X) => call("unlikely", [value]) as SqlExpr<ExprOf<X>>,
  likelihood: <X extends AnyExpr>(value: X, probability: number) => {
    if (typeof probability !== "number" || !(probability >= 0 && probability <= 1)) {
      throw new PbQueryError(`fn.likelihood() takes a probability between 0.0 and 1.0, got ${String(probability)}`);
    }
    // SQLite refuses a bound probability, so it is written into the SQL text.
    return expr(fnNode("likelihood", [operandNode(value), literalNode(probability)])) as SqlExpr<ExprOf<X>>;
  },
  acos: partial("acos"),
  acosh: partial("acosh"),
  asin: partial("asin"),
  asinh: unary("asinh"),
  atan: unary("atan"),
  atan2: <Y extends NumberArg, X extends NumberArg>(y: Y, x: X) => call("atan2", [y, x]) as SqlExpr<Derived<number, [Y, X]>>,
  atanh: partial("atanh"),
  ceil: unary("ceil"),
  ceiling: unary("ceiling"),
  cos: unary("cos"),
  cosh: unary("cosh"),
  degrees: unary("degrees"),
  exp: unary("exp"),
  floor: unary("floor"),
  ln: partial("ln"),
  log: optional("log") as LogFunction,
  log10: partial("log10"),
  log2: partial("log2"),
  mod: <X extends NumberArg, Y extends NumberArg>(value: X, divisor: Y) => call("mod", [value, divisor]) as Bounded<[X, Y]>,
  pi: constant<number>("pi"),
  pow: <X extends NumberArg, Y extends NumberArg>(value: X, exponent: Y) => call("pow", [value, exponent]) as Bounded<[X, Y]>,
  power: <X extends NumberArg, Y extends NumberArg>(value: X, exponent: Y) => call("power", [value, exponent]) as Bounded<[X, Y]>,
  radians: unary("radians"),
  sign: unary("sign"),
  sin: unary("sin"),
  sinh: unary("sinh"),
  sqrt: partial("sqrt"),
  tan: unary("tan"),
  tanh: unary("tanh"),
  trunc: unary("trunc"),
  random: constant<number>("random"),
  randomblob: <N extends NumberArg>(length: N) => call("randomblob", [length]) as SqlExpr<NotNull<Uint8Array, [N]>>,
  zeroblob: <N extends NumberArg>(length: N) => call("zeroblob", [length]) as SqlExpr<NotNull<Uint8Array, [N]>>,
  changes: constant<number>("changes"),
  totalChanges: constant<number>("total_changes"),
  lastInsertRowid: constant<number>("last_insert_rowid"),
  subtype: <X extends ExprArg>(value: X) => call("subtype", [value]) as SqlExpr<NotNull<number, [X]>>,
  sqliteVersion: constant<string>("sqlite_version"),
  sqliteSourceId: constant<string>("sqlite_source_id"),
  sqliteCompileoptionGet: <N extends NumberArg>(index: N) => call("sqlite_compileoption_get", [index]) as SqlExpr<Derived<string, [N], true>>,
  sqliteCompileoptionUsed: <X extends TextArg>(name: X) => call("sqlite_compileoption_used", [name]) as SqlExpr<Derived<boolean, [X]>>,
  sqliteLog: <C extends NumberArg, M extends TextArg>(code: C, message: M) => call("sqlite_log", [code, message]) as SqlExpr<Derived<null, [C, M], true>>,
  sqliteOffset: <X extends SqlFieldOperand<string>>(column: X) => call("sqlite_offset", [column]) as SqlExpr<Derived<number, [X], true>>,
});

function optionalLike(pattern: unknown, value: unknown, escape?: unknown): unknown {
  return call("like", escape === undefined ? [pattern, value] : [pattern, value, escape]);
}

/** A date-time value: a time string, a Julian day or Unix time number, or an expression of either. */
export type TimeValue = TextArg | NumberArg;

/** date(), time(), datetime(): now without arguments, else the value moved by the modifiers; NULL for a bad value. */
export interface DateTimeFunction {
  (): Constant<string>;
  <X extends TimeValue>(value: X, ...modifiers: string[]): SqlExpr<Derived<string, [X], true>>;
}

/** julianday() and unixepoch(): now without arguments, else the value moved by the modifiers as a number. */
export interface DayNumberFunction {
  (): Constant<number>;
  <X extends TimeValue>(value: X, ...modifiers: string[]): SqlExpr<Derived<number, [X], true>>;
}

/** JSON text or a JSONB blob. */
export type JsonArg = TextArg | ExprLike<Uint8Array>;

/** The values json_type() reports. */
export type JsonType = "null" | "true" | "false" | "integer" | "real" | "text" | "array" | "object";

/** The json_valid() flags: 1 RFC-8259 text, 2 JSON5 text, 4 probably JSONB, 8 strict JSONB, or their sums. */
export type JsonValidFlags = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15;

/** Path and value pairs, as json_set() and json_object() take them. */
export type PairShape<A> = A extends readonly [TextArg, ExprArg, ...infer R] ? PairShape<R> : A extends readonly [] ? unknown : never;
export type PairArgs = readonly [TextArg, ExprArg, ...(TextArg | ExprArg)[]];

export interface JsonLengthFunction {
  <J extends JsonArg>(json: J): SqlExpr<Derived<number, [J], true>>;
  <J extends JsonArg, P extends TextArg>(json: J, path: P): SqlExpr<Derived<number, [J, P], true>>;
}

export interface JsonTypeFunction {
  <J extends JsonArg>(json: J): SqlExpr<Derived<JsonType, [J], true>>;
  <J extends JsonArg, P extends TextArg>(json: J, path: P): SqlExpr<Derived<JsonType, [J, P], true>>;
}

export interface JsonValidFunction {
  <J extends JsonArg>(json: J): SqlExpr<Derived<boolean, [J]>>;
  <J extends JsonArg>(json: J, flags: JsonValidFlags): SqlExpr<Derived<boolean, [J]>>;
}

export interface JsonPrettyFunction {
  <J extends JsonArg>(json: J): SqlExpr<Derived<string, [J]>>;
  <J extends JsonArg, I extends TextArg>(json: J, indent: I): SqlExpr<Derived<string, [J]>>;
}

/** group_concat(): the values joined by "," or by the separator, NULL over no row. */
export interface GroupConcatFunction {
  <X extends AnyExpr, S extends string = never>(value: X, options?: AggregateOptions<S>): AggregateExpr<ExprInfo<string, true, ExprOf<X>["tables"] | S, never>>;
  <X extends AnyExpr, P extends TextArg, S extends string = never>(
    value: X,
    separator: P,
    options?: AggregateOptions<S>,
  ): AggregateExpr<ExprInfo<string, true, ExprOf<X>["tables"] | ExprOf<P>["tables"] | S, never>>;
}

function pairs(name: string, values: readonly unknown[]): readonly unknown[] {
  if (values.length % 2 !== 0) throw new PbQueryError(`fn.${name}() takes path (or key) and value pairs, got ${values.length} arguments`);
  return values;
}

const timeCall = (name: FnName) => (value?: unknown, ...modifiers: readonly unknown[]) => call(name, value === undefined ? [] : [value, ...modifiers]);
const optionalJson = (name: FnName) => (json: unknown, extra?: unknown) => call(name, extra === undefined ? [json] : [json, extra]);
const edit =
  (name: FnName, label: string) =>
  <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) =>
    call(name, [json, ...pairs(label, values)]);
const isOptions = (value: unknown) => typeof value === "object" && value !== null && !isExprNode(value);

/** Every value of a JSON or JSONB edit: the JSON, then its paths and values. */
type EditTables<J, A extends readonly unknown[]> = ArgsTables<[J, ...A]>;
type Edited<V, J, A extends readonly unknown[]> = SqlExpr<ExprInfo<V, ExprOf<J>["nullable"], EditTables<J, A>, ExprOf<J>["left"]>>;

/**
 * The date-time, JSON/JSONB and the further aggregate functions of the runtime list, merged into fn under the camelCase
 * of their SQL name. JSONB results are BLOBs and return as Uint8Array.
 */
export const dataFunctions = Object.freeze({
  date: timeCall("date") as DateTimeFunction,
  time: timeCall("time") as DateTimeFunction,
  datetime: timeCall("datetime") as DateTimeFunction,
  julianday: timeCall("julianday") as DayNumberFunction,
  unixepoch: timeCall("unixepoch") as DayNumberFunction,
  timediff: <A extends TimeValue, B extends TimeValue>(a: A, b: B) => call("timediff", [a, b]) as SqlExpr<Derived<string, [A, B], true>>,
  currentDate: () => call("current_date", []) as Constant<string>,
  currentTime: () => call("current_time", []) as Constant<string>,
  currentTimestamp: () => call("current_timestamp", []) as Constant<string>,
  json: <J extends JsonArg>(json: J) => call("json", [json]) as SqlExpr<Derived<string, [J]>>,
  jsonb: <J extends JsonArg>(json: J) => call("jsonb", [json]) as SqlExpr<Derived<Uint8Array, [J]>>,
  jsonArray: <const A extends readonly ExprArg[]>(...values: A) => call("json_array", values) as SqlExpr<NotNull<string, A>>,
  jsonbArray: <const A extends readonly ExprArg[]>(...values: A) => call("jsonb_array", values) as SqlExpr<NotNull<Uint8Array, A>>,
  jsonObject: <const A extends readonly (TextArg | ExprArg)[]>(...entries: A & PairShape<A>) =>
    call("json_object", pairs("jsonObject", entries)) as SqlExpr<NotNull<string, A>>,
  jsonbObject: <const A extends readonly (TextArg | ExprArg)[]>(...entries: A & PairShape<A>) =>
    call("jsonb_object", pairs("jsonbObject", entries)) as SqlExpr<NotNull<Uint8Array, A>>,
  jsonArrayInsert: edit("json_array_insert", "jsonArrayInsert") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<string, J, A>,
  jsonbArrayInsert: edit("jsonb_array_insert", "jsonbArrayInsert") as <J extends JsonArg, const A extends PairArgs>(
    json: J,
    ...values: A & PairShape<A>
  ) => Edited<Uint8Array, J, A>,
  jsonInsert: edit("json_insert", "jsonInsert") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<string, J, A>,
  jsonbInsert: edit("jsonb_insert", "jsonbInsert") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<Uint8Array, J, A>,
  jsonReplace: edit("json_replace", "jsonReplace") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<string, J, A>,
  jsonbReplace: edit("jsonb_replace", "jsonbReplace") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<Uint8Array, J, A>,
  jsonSet: edit("json_set", "jsonSet") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<string, J, A>,
  jsonbSet: edit("jsonb_set", "jsonbSet") as <J extends JsonArg, const A extends PairArgs>(json: J, ...values: A & PairShape<A>) => Edited<Uint8Array, J, A>,
  jsonRemove: <J extends JsonArg, const A extends readonly TextArg[]>(json: J, ...paths: A) => call("json_remove", [json, ...paths]) as Edited<string, J, A>,
  jsonbRemove: <J extends JsonArg, const A extends readonly TextArg[]>(json: J, ...paths: A) => call("jsonb_remove", [json, ...paths]) as Edited<Uint8Array, J, A>,
  jsonPatch: <J extends JsonArg, P extends JsonArg>(json: J, patch: P) => call("json_patch", [json, patch]) as SqlExpr<Derived<string, [J, P]>>,
  jsonbPatch: <J extends JsonArg, P extends JsonArg>(json: J, patch: P) => call("jsonb_patch", [json, patch]) as SqlExpr<Derived<Uint8Array, [J, P]>>,
  /** One path gives the SQL value there (as text), more paths a JSON array of them; NULL where a path selects nothing. */
  jsonExtract: <J extends JsonArg, const A extends readonly [TextArg, ...TextArg[]]>(json: J, ...paths: A) =>
    call("json_extract", [json, ...paths]) as SqlExpr<Derived<string, [J, ...A], true>>,
  jsonbExtract: <J extends JsonArg, const A extends readonly [TextArg, ...TextArg[]]>(json: J, ...paths: A) =>
    call("jsonb_extract", [json, ...paths]) as SqlExpr<Derived<Uint8Array, [J, ...A], true>>,
  jsonArrayLength: optionalJson("json_array_length") as JsonLengthFunction,
  jsonErrorPosition: <X extends JsonArg>(json: X) => call("json_error_position", [json]) as SqlExpr<Derived<number, [X]>>,
  jsonPretty: optionalJson("json_pretty") as JsonPrettyFunction,
  jsonQuote: <X extends ExprArg>(value: X) => call("json_quote", [value]) as SqlExpr<NotNull<string, [X]>>,
  jsonType: optionalJson("json_type") as JsonTypeFunction,
  jsonValid: ((json: unknown, flags?: unknown) => {
    if (flags !== undefined && !(typeof flags === "number" && Number.isInteger(flags) && flags >= 1 && flags <= 15)) {
      throw new PbQueryError(`fn.jsonValid() flags are an integer from 1 to 15, got ${String(flags)}`);
    }
    return call("json_valid", flags === undefined ? [json] : [json, flags]);
  }) as JsonValidFunction,
  groupConcat: ((value: AnyExpr, separator?: unknown, options?: AggregateOptions) =>
    isOptions(separator) || separator === undefined
      ? aggregate("groupConcat", value, separator as AggregateOptions | undefined)
      : aggregate("groupConcat", value, options, [separator])) as GroupConcatFunction,
  stringAgg: <X extends AnyExpr, P extends TextArg, S extends string = never>(value: X, separator: P, options?: AggregateOptions<S>) =>
    aggregate("stringAgg", value, options, [separator]) as AggregateExpr<ExprInfo<string, true, ExprOf<X>["tables"] | ExprOf<P>["tables"] | S, never>>,
  total: <X extends AnyExpr & NumberArg, S extends string = never>(value: X, options?: AggregateOptions<S>) =>
    aggregate("total", value, options) as AggregateExpr<ExprInfo<number, false, ExprOf<X>["tables"] | S, never>>,
  jsonGroupArray: <X extends AnyExpr, S extends string = never>(value: X, options?: AggregateOptions<S>) =>
    aggregate("jsonGroupArray", value, options) as AggregateExpr<ExprInfo<string, false, ExprOf<X>["tables"] | S, never>>,
  jsonbGroupArray: <X extends AnyExpr, S extends string = never>(value: X, options?: AggregateOptions<S>) =>
    aggregate("jsonbGroupArray", value, options) as AggregateExpr<ExprInfo<Uint8Array, false, ExprOf<X>["tables"] | S, never>>,
  jsonGroupObject: <K extends AnyExpr & TextArg, V extends ExprArg, S extends string = never>(key: K, value: V, options?: AggregateOptions<S>) =>
    aggregate("jsonGroupObject", key, options, [value]) as AggregateExpr<ExprInfo<string, false, ExprOf<K>["tables"] | ExprOf<V>["tables"] | S, never>>,
  jsonbGroupObject: <K extends AnyExpr & TextArg, V extends ExprArg, S extends string = never>(key: K, value: V, options?: AggregateOptions<S>) =>
    aggregate("jsonbGroupObject", key, options, [value]) as AggregateExpr<ExprInfo<Uint8Array, false, ExprOf<K>["tables"] | ExprOf<V>["tables"] | S, never>>,
});
