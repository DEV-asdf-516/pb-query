export type FieldKind =
  | "text"
  | "editor"
  | "email"
  | "url"
  | "number"
  | "bool"
  | "date"
  | "autodate"
  | "select"
  | "relation"
  | "file"
  | "json"
  | "geoPoint"
  | "password";

export type ValueType = "string" | "string[]" | "number" | "boolean" | "json" | "geoPoint" | "writeOnly";

export type SqlStorageType = "TEXT" | "NUMERIC" | "BOOLEAN" | "JSON";

export interface FieldSpec {
  readonly kind: FieldKind;
  readonly valueType: ValueType;
  readonly sqlType: SqlStorageType;
  readonly required: boolean;
  readonly notNull: boolean;
  readonly multi: boolean;
  readonly hidden: boolean;
  readonly autogenerate: boolean;
  readonly values?: readonly string[];
  /** A derived-table column over a BLOB result: scanned through hex() and returned as Uint8Array. */
  readonly blob?: true;
  /** unique: a single-column UNIQUE index on the relation, so its back-relation expands to one record. */
  readonly relation?: { readonly target: string; readonly cardinality: "single" | "multiple"; readonly unique?: true };
}

type NoOptions = Record<never, never>;

export interface FieldOptions {
  readonly required?: boolean;
  readonly hidden?: boolean;
  readonly autogenerate?: boolean;
}

export interface MultiOptions extends FieldOptions {
  readonly multi?: boolean;
}

export interface RelationOptions extends MultiOptions {
  readonly unique?: boolean;
}

export interface GeoPoint {
  lon: number;
  lat: number;
}

export interface DefInfo<
  K extends FieldKind = FieldKind,
  V = unknown,
  M extends boolean = boolean,
  Null extends boolean = boolean,
  Req extends boolean = boolean,
  Hidden extends boolean = boolean,
  Target extends string = string,
  TR = unknown,
  Auto extends boolean = boolean,
  Unique extends boolean = boolean,
> {
  kind: K;
  value: V;
  multi: M;
  nullable: Null;
  required: Req;
  hidden: Hidden;
  target: Target;
  targetRecord: TR;
  autogenerate: Auto;
  unique: Unique;
}

declare const DEF_INFO: unique symbol;

export interface FieldDef<D extends DefInfo = DefInfo> {
  readonly spec: FieldSpec;
  readonly [DEF_INFO]?: D;
}

type Flag<O, P extends string> = O extends { readonly [K in P]: true } ? true : false;

type Def<K extends FieldKind, V, O, M extends boolean = false, Null extends boolean = false, Target extends string = never, TR = never> = FieldDef<
  DefInfo<K, V, M, Null, Flag<O, "required">, Flag<O, "hidden">, Target, TR, Flag<O, "autogenerate">, Flag<O, "unique">>
>;

const STORAGE: Readonly<Record<FieldKind, { readonly valueType: ValueType; readonly sqlType: SqlStorageType; readonly notNull: boolean }>> =
  Object.freeze({
    text: { valueType: "string", sqlType: "TEXT", notNull: true },
    editor: { valueType: "string", sqlType: "TEXT", notNull: true },
    email: { valueType: "string", sqlType: "TEXT", notNull: true },
    url: { valueType: "string", sqlType: "TEXT", notNull: true },
    number: { valueType: "number", sqlType: "NUMERIC", notNull: true },
    bool: { valueType: "boolean", sqlType: "BOOLEAN", notNull: true },
    date: { valueType: "string", sqlType: "TEXT", notNull: true },
    autodate: { valueType: "string", sqlType: "TEXT", notNull: true },
    select: { valueType: "string", sqlType: "TEXT", notNull: true },
    relation: { valueType: "string", sqlType: "TEXT", notNull: true },
    file: { valueType: "string", sqlType: "TEXT", notNull: true },
    json: { valueType: "json", sqlType: "JSON", notNull: false },
    geoPoint: { valueType: "geoPoint", sqlType: "JSON", notNull: true },
    password: { valueType: "writeOnly", sqlType: "TEXT", notNull: true },
  });

function define(
  kind: FieldKind,
  options: MultiOptions | undefined,
  extra?: Pick<FieldSpec, "values" | "relation">,
): FieldDef {
  const multi = options?.multi === true;
  const storage = STORAGE[kind];
  const spec: FieldSpec = Object.freeze({
    kind,
    valueType: multi ? "string[]" : storage.valueType,
    sqlType: multi ? "JSON" : storage.sqlType,
    required: options?.required === true,
    notNull: storage.notNull,
    multi,
    hidden: options?.hidden === true,
    autogenerate: options?.autogenerate === true,
    ...extra,
  });
  return Object.freeze({ spec });
}

function relation<TR, const T extends string, const O extends RelationOptions & { readonly multi: true } = { multi: true }>(
  target: T,
  options: O,
): Def<"relation", string, O, true, false, T, TR>;
function relation<TR, const T extends string, const O extends RelationOptions & { readonly multi?: false } = NoOptions>(
  target: T,
  options?: O,
): Def<"relation", string, O, false, false, T, TR>;
function relation(target: string, options?: RelationOptions): FieldDef {
  const cardinality = options?.multi === true ? "multiple" : "single";
  return define("relation", options, { relation: Object.freeze({ target, cardinality, ...(options?.unique === true ? { unique: true as const } : {}) }) });
}

function select<const Vs extends readonly string[], const O extends MultiOptions & { readonly multi: true }>(
  values: Vs,
  options: O,
): Def<"select", Vs[number], O, true>;
function select<const Vs extends readonly string[], const O extends MultiOptions & { readonly multi?: false } = NoOptions>(
  values: Vs,
  options?: O,
): Def<"select", Vs[number], O>;
function select(values: readonly string[], options?: MultiOptions): FieldDef {
  return define("select", options, { values: Object.freeze([...values]) });
}

function file<const O extends MultiOptions & { readonly multi: true }>(options: O): Def<"file", string, O, true>;
function file<const O extends MultiOptions & { readonly multi?: false } = NoOptions>(options?: O): Def<"file", string, O>;
function file(options?: MultiOptions): FieldDef {
  return define("file", options);
}

export const f = Object.freeze({
  text: <const O extends FieldOptions = NoOptions>(options?: O) => define("text", options) as Def<"text", string, O>,
  editor: <const O extends FieldOptions = NoOptions>(options?: O) => define("editor", options) as Def<"editor", string, O>,
  email: <const O extends FieldOptions = NoOptions>(options?: O) => define("email", options) as Def<"email", string, O>,
  url: <const O extends FieldOptions = NoOptions>(options?: O) => define("url", options) as Def<"url", string, O>,
  number: <const O extends FieldOptions = NoOptions>(options?: O) => define("number", options) as Def<"number", number, O>,
  bool: <const O extends FieldOptions = NoOptions>(options?: O) => define("bool", options) as Def<"bool", boolean, O>,
  date: <const O extends FieldOptions = NoOptions>(options?: O) => define("date", options) as Def<"date", string, O>,
  autodate: <const O extends FieldOptions = NoOptions>(options?: O) => define("autodate", options) as Def<"autodate", string, O>,
  select,
  relation,
  file,
  json: <T = unknown, const O extends FieldOptions = NoOptions>(options?: O) => define("json", options) as Def<"json", T, O, false, true>,
  geoPoint: <const O extends FieldOptions = NoOptions>(options?: O) => define("geoPoint", options) as Def<"geoPoint", GeoPoint, O>,
  password: <const O extends FieldOptions = NoOptions>(options?: O) => define("password", options) as Def<"password", never, O>,
});
