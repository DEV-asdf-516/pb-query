import type { Diagnostic } from "./model.js";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Normalizes a PocketBase collections export (an array or a list response with `items`): collections sorted by name,
 * each collection's top-level created/updated dropped, everything else kept as is, serialized with 2-space indentation.
 */
export function normalizeSchema(input: unknown): { ok: true; json: string } | { ok: false; diagnostics: Diagnostic[] } {
  const collections = Array.isArray(input) ? input : isObject(input) && Array.isArray(input.items) ? input.items : undefined;
  if (collections === undefined) {
    return {
      ok: false,
      diagnostics: [{ path: "<schema>", message: "malformed input: expected a JSON array of collections or an object with an items array" }],
    };
  }
  const diagnostics: Diagnostic[] = [];
  const kept: { name: string; collection: Json }[] = [];
  collections.forEach((raw: unknown, index) => {
    if (!isObject(raw) || typeof raw.name !== "string") {
      diagnostics.push({ path: `collections[${index}]`, message: "malformed collection entry: expected an object with a name" });
      return;
    }
    const collection = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "created" && key !== "updated"));
    kept.push({ name: raw.name, collection });
  });
  if (diagnostics.length > 0) return { ok: false, diagnostics };
  kept.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const sorted = kept.map(({ collection }) => collection);
  return { ok: true, json: `${JSON.stringify(sorted, null, 2)}\n` };
}
