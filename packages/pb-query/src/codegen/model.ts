import type { FieldKind, FieldSettings } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import type { CollectionKind } from "../schema/tables.js";

export interface Diagnostic {
  readonly path: string;
  readonly message: string;
}

/** The settings the schema file gives a value, zero values included, in the order of the allow-list. */
export type SettingsModel = FieldSettings & { readonly collectionId?: string };

export interface FieldModel {
  readonly name: string;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly hidden: boolean;
  readonly autogenerate: boolean;
  readonly multi: boolean;
  readonly values: readonly string[];
  readonly target: string;
  /** A relation with a single-column UNIQUE index: its back-relation expands to one record. */
  readonly unique: boolean;
  readonly settings: SettingsModel;
}

export interface CollectionModel {
  readonly id: string;
  readonly system: boolean;
  readonly name: string;
  readonly kind: CollectionKind;
  readonly exportName: string;
  readonly typeBase: string;
  readonly fields: readonly FieldModel[];
}

const FIELD_KINDS: readonly FieldKind[] = [
  "text", "editor", "email", "url", "number", "bool", "date", "autodate",
  "select", "relation", "file", "json", "geoPoint", "password",
];
const COLLECTION_KINDS: readonly CollectionKind[] = ["base", "auth", "view"];
const MULTI_KINDS: readonly FieldKind[] = ["select", "relation", "file"];

type SettingType = "boolean" | "number" | "string" | "strings";

const COMMON_SETTINGS = { system: "boolean", presentable: "boolean" } as const;
const DOMAIN_SETTINGS = { ...COMMON_SETTINGS, exceptDomains: "strings", onlyDomains: "strings" } as const;

/** The only field settings copied from a schema file; every other property is ignored. */
const FIELD_SETTINGS: Readonly<Record<FieldKind, Readonly<Record<string, SettingType>>>> = {
  text: { ...COMMON_SETTINGS, primaryKey: "boolean", min: "number", max: "number", pattern: "string", autogeneratePattern: "string" },
  editor: { ...COMMON_SETTINGS, maxSize: "number", convertURLs: "boolean" },
  email: DOMAIN_SETTINGS,
  url: DOMAIN_SETTINGS,
  number: { ...COMMON_SETTINGS, min: "number", max: "number", onlyInt: "boolean" },
  bool: COMMON_SETTINGS,
  date: { ...COMMON_SETTINGS, min: "string", max: "string" },
  autodate: { ...COMMON_SETTINGS, onCreate: "boolean", onUpdate: "boolean" },
  select: { ...COMMON_SETTINGS, maxSelect: "number" },
  relation: { ...COMMON_SETTINGS, collectionId: "string", cascadeDelete: "boolean", minSelect: "number", maxSelect: "number" },
  file: { ...COMMON_SETTINGS, maxSelect: "number", maxSize: "number", mimeTypes: "strings", thumbs: "strings", protected: "boolean" },
  json: { ...COMMON_SETTINGS, maxSize: "number" },
  geoPoint: COMMON_SETTINGS,
  password: { ...COMMON_SETTINGS, min: "number", max: "number", pattern: "string", cost: "number" },
};

const RESERVED = new Set([
  "abstract", "arguments", "await", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue",
  "debugger", "default", "delete", "do", "double", "else", "enum", "eval", "export", "extends", "false", "final",
  "finally", "float", "for", "function", "goto", "if", "implements", "import", "in", "instanceof", "int",
  "interface", "let", "long", "native", "new", "null", "package", "private", "protected", "public", "return",
  "short", "static", "super", "switch", "synchronized", "this", "throw", "throws", "transient", "true", "try",
  "typeof", "var", "void", "volatile", "while", "with", "yield", "any", "as", "declare", "module", "namespace",
  "never", "number", "object", "string", "symbol", "type", "undefined", "unknown",
]);

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function words(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").split(/[^A-Za-z0-9]+/).filter((word) => word !== "");
}

function identifierProblem(name: string, what: string): string | undefined {
  try {
    assertIdentifier(name, what);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

function optionalBoolean(field: Json, key: string): boolean | undefined {
  const value = field[key];
  return value === undefined || typeof value === "boolean" ? value === true : undefined;
}

function hasType(value: unknown, type: SettingType): boolean {
  return type === "strings" ? Array.isArray(value) && value.every((item) => typeof item === "string") : typeof value === type;
}

/**
 * The allowed settings of a field as the file has them, without those that are null, which PocketBase writes for a limit that is not
 * set; undefined when one has another type than PocketBase gives it.
 */
function parseSettings(field: Json, kind: FieldKind): SettingsModel | undefined {
  const given = Object.entries(FIELD_SETTINGS[kind]).filter(([key]) => field[key] !== undefined && field[key] !== null);
  if (!given.every(([key, type]) => hasType(field[key], type))) return undefined;
  return Object.fromEntries(given.map(([key]) => [key, field[key]]));
}

interface RawField {
  readonly name: string;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly hidden: boolean;
  readonly autogenerate: boolean;
  readonly multi: boolean;
  readonly values: readonly string[];
  readonly targetId: string;
  readonly settings: SettingsModel;
}

function parseField(raw: unknown, path: string, diagnostics: Diagnostic[]): RawField | undefined {
  if (!isObject(raw) || typeof raw.name !== "string" || typeof raw.type !== "string") {
    diagnostics.push({ path, message: "malformed field entry: expected an object with string name and type" });
    return undefined;
  }
  const fieldPath = `${path.slice(0, path.lastIndexOf(".fields["))}.${raw.name}`;
  const kind = raw.type as FieldKind;
  if (!FIELD_KINDS.includes(kind)) {
    diagnostics.push({ path: fieldPath, message: `unsupported field type ${JSON.stringify(raw.type)}` });
    return undefined;
  }
  if (raw.name === "__proto__") {
    diagnostics.push({ path: fieldPath, message: "field name __proto__ is not supported" });
    return undefined;
  }
  const nameProblem = identifierProblem(raw.name, "field name");
  if (nameProblem !== undefined) {
    diagnostics.push({ path: fieldPath, message: nameProblem });
    return undefined;
  }
  const required = optionalBoolean(raw, "required");
  const hidden = optionalBoolean(raw, "hidden");
  const settings = parseSettings(raw, kind);
  const maxSelect = raw.maxSelect;
  const values = raw.values;
  const shapeOk =
    required !== undefined &&
    hidden !== undefined &&
    settings !== undefined &&
    (!MULTI_KINDS.includes(kind) || typeof maxSelect === "number") &&
    (kind !== "select" || (Array.isArray(values) && values.length > 0 && values.every((v) => typeof v === "string"))) &&
    (kind !== "relation" || typeof raw.collectionId === "string");
  if (!shapeOk) {
    diagnostics.push({ path: fieldPath, message: `unsupported option shape for ${kind} field` });
    return undefined;
  }
  return {
    name: raw.name,
    kind,
    required,
    hidden,
    autogenerate: kind === "text" && typeof raw.autogeneratePattern === "string" && raw.autogeneratePattern !== "",
    multi: MULTI_KINDS.includes(kind) && (maxSelect as number) > 1,
    values: kind === "select" ? (values as string[]) : [],
    targetId: kind === "relation" ? (raw.collectionId as string) : "",
    settings,
  };
}

const UNIQUE_INDEX = /^\s*CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+\S+\s*\(([^(),]+)\)/i;

/** Columns that a CREATE UNIQUE INDEX covers on their own. */
function uniqueColumns(indexes: readonly string[]): Set<string> {
  const columns = new Set<string>();
  for (const index of indexes) {
    const column = UNIQUE_INDEX.exec(index)?.[1];
    if (column !== undefined) columns.add(column.trim().split(/\s+/)[0]?.replace(/^[`"[]|[`"\]]$/g, "") ?? "");
  }
  return columns;
}

export function buildModel(
  schema: unknown,
  rename: Readonly<Record<string, string>>,
): { collections: CollectionModel[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (!Array.isArray(schema)) {
    return { collections: [], diagnostics: [{ path: "<schema>", message: "malformed input: expected a JSON array of collection objects" }] };
  }

  const parsed: { id: string; system: boolean; name: string; kind: CollectionKind; fields: RawField[]; uniqueColumns: Set<string> }[] = [];
  schema.forEach((raw: unknown, index) => {
    const path = `collections[${index}]`;
    if (!isObject(raw) || typeof raw.name !== "string" || !Array.isArray(raw.fields) || typeof raw.id !== "string") {
      diagnostics.push({ path, message: "malformed collection entry: expected id, name and fields" });
      return;
    }
    if (!COLLECTION_KINDS.includes(raw.type as CollectionKind)) {
      diagnostics.push({ path: raw.name, message: `unsupported collection type ${JSON.stringify(raw.type)}` });
      return;
    }
    const fields = raw.fields
      .map((field: unknown, j) => parseField(field, `${raw.name}.fields[${j}]`, diagnostics))
      .filter((field): field is RawField => field !== undefined);
    const indexes = Array.isArray(raw.indexes) ? raw.indexes.filter((index): index is string => typeof index === "string") : [];
    parsed.push({ id: raw.id, system: raw.system === true, name: raw.name, kind: raw.type as CollectionKind, fields, uniqueColumns: uniqueColumns(indexes) });
  });

  const namesById = new Map(parsed.map((c) => [c.id, c.name]));
  const owners = new Map<string, string>([["pbq", "<module>"]]);
  const collections: CollectionModel[] = [];
  for (const c of [...parsed].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const exportName = rename[c.name] ?? words(c.name).join("_").toUpperCase();
    const typeBase = words(exportName).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join("");
    const problem = identifierProblem(exportName, "export name") ?? identifierProblem(c.name, "collection name");
    if (problem !== undefined) {
      diagnostics.push({ path: c.name, message: problem });
      continue;
    }
    if (RESERVED.has(exportName)) {
      diagnostics.push({ path: c.name, message: `export name ${exportName} is a reserved word; use --rename` });
      continue;
    }
    const topLevel = [exportName, `${typeBase}Record`, `${typeBase}Create`, `${typeBase}Update`, `${typeBase}Expand`];
    const clash = topLevel.find((name) => owners.has(name));
    if (clash !== undefined) {
      diagnostics.push({ path: c.name, message: `export name ${clash} collides with collection ${owners.get(clash)}; use --rename` });
      continue;
    }
    topLevel.forEach((name) => owners.set(name, c.name));

    const fields: FieldModel[] = [];
    for (const field of c.fields) {
      const target = field.kind === "relation" ? namesById.get(field.targetId) : "";
      if (target === undefined) {
        diagnostics.push({ path: `${c.name}.${field.name}`, message: `relation target collection ${field.targetId} not found` });
        continue;
      }
      fields.push({
        name: field.name,
        kind: field.kind,
        required: field.required,
        hidden: field.hidden,
        autogenerate: field.autogenerate,
        multi: field.multi,
        values: field.values,
        target,
        unique: field.kind === "relation" && c.uniqueColumns.has(field.name),
        settings: field.settings,
      });
    }
    collections.push({ id: c.id, system: c.system, name: c.name, kind: c.kind, exportName, typeBase, fields });
  }
  return { collections, diagnostics };
}
