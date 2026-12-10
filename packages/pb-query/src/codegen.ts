import { emitModule } from "./codegen/emit.js";
import { buildModel, type Diagnostic } from "./codegen/model.js";

export type { Diagnostic } from "./codegen/model.js";
export { normalizeSchema } from "./codegen/normalize.js";

export interface CodegenOptions {
  rename?: Record<string, string>;
}

export function generateSchemaModule(
  schema: unknown,
  options?: CodegenOptions,
): { ok: true; code: string } | { ok: false; diagnostics: Diagnostic[] } {
  const { collections, diagnostics } = buildModel(schema, options?.rename ?? {});
  return diagnostics.length > 0 ? { ok: false, diagnostics } : { ok: true, code: emitModule(collections) };
}

export function checkSchemaModule(schema: unknown, current: string, options?: CodegenOptions): { ok: boolean; diagnostics: Diagnostic[] } {
  const generated = generateSchemaModule(schema, options);
  if (!generated.ok) return generated;
  return generated.code === current
    ? { ok: true, diagnostics: [] }
    : { ok: false, diagnostics: [{ path: "<module>", message: "generated module is stale; run pb-query generate" }] };
}
