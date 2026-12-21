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

/**
 * The data settings of PocketBase's field types beyond required, hidden, values and the relation target, under their native
 * names. An absent setting has PocketBase's default.
 */
export interface FieldSettings {
  readonly system?: boolean;
  readonly presentable?: boolean;
  readonly primaryKey?: boolean;
  /** text and password: length limits; number: value limits; date: the earliest and latest date. */
  readonly min?: number | string;
  readonly max?: number | string;
  readonly pattern?: string;
  readonly autogeneratePattern?: string;
  readonly onlyInt?: boolean;
  readonly maxSize?: number;
  readonly convertURLs?: boolean;
  readonly exceptDomains?: readonly string[];
  readonly onlyDomains?: readonly string[];
  readonly onCreate?: boolean;
  readonly onUpdate?: boolean;
  readonly cost?: number;
  readonly minSelect?: number;
  readonly maxSelect?: number;
  readonly cascadeDelete?: boolean;
  readonly mimeTypes?: readonly string[];
  readonly thumbs?: readonly string[];
  readonly protected?: boolean;
}

export interface FieldSpec extends FieldSettings {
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
  /**
   * unique: a single-column UNIQUE index on the relation, so its back-relation expands to one record. collectionId: the
   * target's ID in the schema snapshot.
   */
  readonly relation?: { readonly target: string; readonly cardinality: "single" | "multiple"; readonly unique?: true; readonly collectionId?: string };
}

/**
 * Marks the spec of a field whose kind is known at run time only: its kind says nothing about the stored value, so the JSVM
 * adapters take the kind from the live collection.
 */
export const RUNTIME_KIND: unique symbol = Symbol("pb-query.runtimeKind");

type NoOptions = Record<never, never>;

export interface FieldOptions {
  readonly required?: boolean;
  readonly hidden?: boolean;
  readonly autogenerate?: boolean;
  readonly system?: boolean;
  readonly presentable?: boolean;
}

export interface TextOptions extends FieldOptions {
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: string;
  /** A non-empty pattern implies autogenerate. */
  readonly autogeneratePattern?: string;
  readonly primaryKey?: boolean;
}

export interface EditorOptions extends FieldOptions {
  readonly maxSize?: number;
  readonly convertURLs?: boolean;
}

/** email and url. */
export interface DomainOptions extends FieldOptions {
  readonly exceptDomains?: readonly string[];
  readonly onlyDomains?: readonly string[];
}

export interface NumberOptions extends FieldOptions {
  readonly min?: number;
  readonly max?: number;
  readonly onlyInt?: boolean;
}

export interface DateOptions extends FieldOptions {
  readonly min?: string;
  readonly max?: string;
}

export interface AutodateOptions extends FieldOptions {
  readonly onCreate?: boolean;
  readonly onUpdate?: boolean;
}

export interface JsonOptions extends FieldOptions {
  readonly maxSize?: number;
}

export interface PasswordOptions extends FieldOptions {
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: string;
  readonly cost?: number;
}

export interface MultiOptions extends FieldOptions {
  readonly multi?: boolean;
}

export interface SelectOptions extends MultiOptions {
  readonly maxSelect?: number;
}

export interface RelationOptions extends MultiOptions {
  readonly unique?: boolean;
  /** The target collection's ID in the schema snapshot. */
  readonly collectionId?: string;
  readonly cascadeDelete?: boolean;
  readonly minSelect?: number;
  readonly maxSelect?: number;
}

export interface FileOptions extends MultiOptions {
  readonly maxSelect?: number;
  readonly maxSize?: number;
  readonly mimeTypes?: readonly string[];
  readonly thumbs?: readonly string[];
  readonly protected?: boolean;
}

type Multiple = { readonly multi: true };
type Single = { readonly multi?: false; readonly maxSelect?: 0 | 1 };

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
  Thumbs extends string = string,
  Protected extends boolean = boolean,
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
  thumbs: Thumbs;
  protected: Protected;
}

declare const DEF_INFO: unique symbol;

export interface FieldDef<D extends DefInfo = DefInfo> {
  readonly spec: FieldSpec;
  readonly [DEF_INFO]?: D;
}

type Flag<O, P extends string> = O extends { readonly [K in P]: true } ? true : false;

type AutogenerateFlag<O> = O extends { readonly autogeneratePattern: infer P } ? (P extends "" ? Flag<O, "autogenerate"> : true) : Flag<O, "autogenerate">;
type ThumbsOf<O> = O extends { readonly thumbs: readonly (infer T extends string)[] } ? T : never;

type Def<K extends FieldKind, V, O, M extends boolean = false, Null extends boolean = false, Target extends string = never, TR = never> = FieldDef<
  DefInfo<K, V, M, Null, Flag<O, "required">, Flag<O, "hidden">, Target, TR, AutogenerateFlag<O>, Flag<O, "unique">, ThumbsOf<O>, Flag<O, "protected">>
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

const SETTINGS: Readonly<Record<keyof FieldSettings, true>> = {
  system: true, presentable: true, primaryKey: true, min: true, max: true, pattern: true, autogeneratePattern: true, onlyInt: true,
  maxSize: true, convertURLs: true, exceptDomains: true, onlyDomains: true, onCreate: true, onUpdate: true, cost: true, minSelect: true,
  maxSelect: true, cascadeDelete: true, mimeTypes: true, thumbs: true, protected: true,
};

function addSettings(spec: Record<string, unknown>, options: FieldSettings): void {
  for (const key of Object.keys(options) as (keyof FieldSettings)[]) {
    const value = options[key];
    if (SETTINGS[key] === true && value !== undefined) spec[key] = Array.isArray(value) ? Object.freeze([...value]) : value;
  }
}

function define(
  kind: FieldKind,
  options: (MultiOptions & FieldSettings) | undefined,
  extra?: Pick<FieldSpec, "values" | "relation">,
): FieldDef {
  const multi = options?.multi === true;
  const storage = STORAGE[kind];
  const spec: FieldSpec = {
    kind,
    valueType: multi ? "string[]" : storage.valueType,
    sqlType: multi ? "JSON" : storage.sqlType,
    required: options?.required === true,
    notNull: storage.notNull,
    multi,
    hidden: options?.hidden === true,
    autogenerate: options?.autogenerate === true || (options?.autogeneratePattern ?? "") !== "",
  };
  if (options !== undefined) addSettings(spec as FieldSpec & Record<string, unknown>, options);
  return Object.freeze({ spec: Object.freeze(Object.assign(spec, extra)) });
}

function relation<TR, const T extends string, const O extends RelationOptions & Multiple = { multi: true }>(
  target: T,
  options: O,
): Def<"relation", string, O, true, false, T, TR>;
function relation<TR, const T extends string, const O extends RelationOptions & Single = NoOptions>(
  target: T,
  options?: O,
): Def<"relation", string, O, false, false, T, TR>;
function relation(target: string, options?: RelationOptions): FieldDef {
  const cardinality = options?.multi === true ? "multiple" : "single";
  const collectionId = options?.collectionId;
  return define("relation", options, {
    relation: Object.freeze({ target, cardinality, ...(options?.unique === true ? { unique: true as const } : {}), ...(collectionId === undefined ? {} : { collectionId }) }),
  });
}

function select<const Vs extends readonly string[], const O extends SelectOptions & Multiple>(
  values: Vs,
  options: O,
): Def<"select", Vs[number], O, true>;
function select<const Vs extends readonly string[], const O extends SelectOptions & Single = NoOptions>(
  values: Vs,
  options?: O,
): Def<"select", Vs[number], O>;
function select(values: readonly string[], options?: SelectOptions): FieldDef {
  return define("select", options, { values: Object.freeze([...values]) });
}

function file<const O extends FileOptions & Multiple>(options: O): Def<"file", string, O, true>;
function file<const O extends FileOptions & Single = NoOptions>(options?: O): Def<"file", string, O>;
function file(options?: FileOptions): FieldDef {
  return define("file", options);
}

export const f = Object.freeze({
  text: <const O extends TextOptions = NoOptions>(options?: O) => define("text", options) as Def<"text", string, O>,
  editor: <const O extends EditorOptions = NoOptions>(options?: O) => define("editor", options) as Def<"editor", string, O>,
  email: <const O extends DomainOptions = NoOptions>(options?: O) => define("email", options) as Def<"email", string, O>,
  url: <const O extends DomainOptions = NoOptions>(options?: O) => define("url", options) as Def<"url", string, O>,
  number: <const O extends NumberOptions = NoOptions>(options?: O) => define("number", options) as Def<"number", number, O>,
  bool: <const O extends FieldOptions = NoOptions>(options?: O) => define("bool", options) as Def<"bool", boolean, O>,
  date: <const O extends DateOptions = NoOptions>(options?: O) => define("date", options) as Def<"date", string, O>,
  autodate: <const O extends AutodateOptions = NoOptions>(options?: O) => define("autodate", options) as Def<"autodate", string, O>,
  select,
  relation,
  file,
  json: <T = unknown, const O extends JsonOptions = NoOptions>(options?: O) => define("json", options) as Def<"json", T, O, false, true>,
  geoPoint: <const O extends FieldOptions = NoOptions>(options?: O) => define("geoPoint", options) as Def<"geoPoint", GeoPoint, O>,
  password: <const O extends PasswordOptions = NoOptions>(options?: O) => define("password", options) as Def<"password", never, O>,
});
