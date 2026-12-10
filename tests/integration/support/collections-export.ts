import { normalizeSchema } from "../../../packages/pb-query/src/codegen.js";

export async function exportCollections(url: string, superuserToken: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(`${url}/api/collections?perPage=500`, { headers: { Authorization: superuserToken } });
  if (!response.ok) throw new Error(`Collections export failed: HTTP ${response.status} ${await response.text()}`);
  const normalized = normalizeSchema(await response.json());
  if (!normalized.ok) throw new Error(`Collections export is malformed: ${normalized.diagnostics.map((d) => `${d.path}: ${d.message}`).join("; ")}`);
  return JSON.parse(normalized.json) as Record<string, unknown>[];
}
