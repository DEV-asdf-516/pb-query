import type { CollectionModel, FieldModel } from "./model.js";

const q = (value: string): string => JSON.stringify(value);

function typeBaseOf(collections: readonly CollectionModel[], name: string): string {
  return (collections.find((c) => c.name === name) as CollectionModel).typeBase;
}

function valueType(field: FieldModel): string {
  switch (field.kind) {
    case "number":
      return "number";
    case "bool":
      return "boolean";
    case "select":
      return field.values.map(q).join(" | ");
    case "json":
      return "unknown";
    case "geoPoint":
      return "pbq.GeoPoint";
    case "password":
      return "never";
    case "relation":
    case "text":
    case "editor":
    case "email":
    case "url":
    case "date":
    case "autodate":
    case "file":
      return "string";
  }
}

function recordValue(field: FieldModel): string {
  const value = valueType(field);
  if (field.kind !== "select") return field.multi ? `${value}[]` : value;
  if (field.multi) return `(${value})[]`;
  return field.required ? value : `${value} | ""`;
}

function objectType(entries: readonly string[]): string {
  return entries.length === 0 ? "Record<never, never>" : `{\n${entries.map((e) => `  ${e};\n`).join("")}}`;
}

function options(field: FieldModel): { value: string; type: string } | undefined {
  const flags: [string, boolean][] = [
    ["required", field.required],
    ["hidden", field.hidden],
    ["autogenerate", field.autogenerate],
    ["multi", field.multi],
    ["unique", field.unique],
  ];
  const set: [string, unknown][] = [...flags.filter(([, on]) => on), ...Object.entries(field.settings)];
  if (set.length === 0) return undefined;
  return {
    value: `{ ${set.map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(", ")} }`,
    type: `{ ${set.map(([key, value]) => `readonly ${key}: ${JSON.stringify(value)}`).join("; ")} }`,
  };
}

function constructor(field: FieldModel, collections: readonly CollectionModel[]): string {
  const opts = options(field);
  switch (field.kind) {
    case "select":
      return `pbq.f.select([${field.values.map(q).join(", ")}]${opts ? `, ${opts.value}` : ""})`;
    case "relation": {
      const typeArgs = [`${typeBaseOf(collections, field.target)}Record`, q(field.target), ...(opts ? [opts.type] : [])];
      return `pbq.f.relation<${typeArgs.join(", ")}>(${q(field.target)}${opts ? `, ${opts.value}` : ""})`;
    }
    case "json":
      return opts ? `pbq.f.json<unknown, ${opts.type}>(${opts.value})` : "pbq.f.json()";
    default:
      return `pbq.f.${field.kind}(${opts ? opts.value : ""})`;
  }
}

function defType(field: FieldModel, collections: readonly CollectionModel[]): string {
  const target = field.kind === "relation" ? q(field.target) : "never";
  const targetRecord = field.kind === "relation" ? `${typeBaseOf(collections, field.target)}Record` : "never";
  const args = [
    q(field.kind),
    valueType(field),
    String(field.multi),
    String(field.kind === "json"),
    String(field.required),
    String(field.hidden),
    target,
    targetRecord,
    String(field.autogenerate),
    ...(field.kind === "file" ? ["false", (field.settings.thumbs ?? []).map(q).join(" | ") || "never", String(field.settings.protected === true)] : []),
    ...(field.unique ? ["true"] : []),
  ];
  return `pbq.FieldDef<pbq.DefInfo<${args.join(", ")}>>`;
}

function emitCollection(c: CollectionModel, collections: readonly CollectionModel[]): string {
  const isAuth = c.kind === "auth";
  const read = c.fields
    .filter((f) => f.kind !== "password")
    .map((f) => {
      const optional = f.hidden || (isAuth && (f.name === "email" || f.name === "tokenKey"));
      return `${q(f.name)}${optional ? "?" : ""}: ${recordValue(f)}`;
    });
  const writable = c.fields.filter((f) => f.kind !== "autodate");
  const create = writable.map((f) => {
    const optional = !f.required || f.name === "id" || f.autogenerate;
    return `${q(f.name)}${optional ? "?" : ""}: ${f.kind === "password" ? "string" : recordValue(f)}`;
  });
  const update = writable
    .filter((f) => f.name !== "id")
    .map((f) => `${q(f.name)}?: ${f.kind === "password" ? "string" : recordValue(f)}`);
  const expand = c.fields
    .filter((f) => f.kind === "relation")
    .map((f) => `${q(f.name)}?: ${typeBaseOf(collections, f.target)}Record${f.multi ? "[]" : ""}`);

  const blocks = [`export type ${c.typeBase}Record = ${objectType(read)};\n`];
  if (c.kind !== "view") {
    blocks.push(`export type ${c.typeBase}Create = ${objectType(create)};\n`);
    blocks.push(`export type ${c.typeBase}Update = ${objectType(update)};\n`);
  }
  blocks.push(`export type ${c.typeBase}Expand = ${objectType(expand)};\n`);
  const fieldTypes = c.fields.map((f) => `  readonly ${q(f.name)}: ${defType(f, collections)};\n`).join("");
  const fieldValues = c.fields.map((f) => `  ${q(f.name)}: ${constructor(f, collections)},\n`).join("");
  blocks.push(
    `export const ${c.exportName}: pbq.RecordCollection<${q(c.name)}, ${q(c.kind)}, {\n${fieldTypes}}, string> = pbq.collection(${q(c.name)}, ${q(c.kind)}, {\n${fieldValues}}, { id: ${q(c.id)}${c.system ? ", system: true" : ""} });\n`,
  );
  return blocks.join("\n");
}

export function emitModule(collections: readonly CollectionModel[]): string {
  const header = "// Generated by pb-query. Do not edit.\nimport * as pbq from \"pb-query\";\n";
  return [header, ...collections.map((c) => emitCollection(c, collections))].join("\n");
}
