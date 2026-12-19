declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: <T>(model: T) => ArrayLike<T>;

/** The native query path the hand-written SQL of a hook module runs through. */
export interface RawApp {
  db(): { newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void; execute(): unknown } } };
}

/** Hand-written SQL read through the native API, converted the way createDbx returns rows (nullable slots through valueOf). */
export function rawRows(app: RawApp, sql: string, params: Record<string, unknown>, shape: Record<string, unknown>): Record<string, unknown>[] {
  const rows = arrayOf(new DynamicModel(shape));
  app.db().newQuery(sql).bind(params).all(rows);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const model = rows[i] as Record<string, unknown>;
    const row: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const value = model[key];
      row[key] = typeof shape[key] === "object" ? (value === null || value === undefined ? null : (value as { valueOf(): unknown }).valueOf()) : value;
    }
    out.push(row);
  }
  return out;
}

/** Rows, or the error text when SQLite (or pb-query) rejects the query. */
export function attempt(run: () => unknown): unknown {
  try {
    return { rows: run() };
  } catch (error) {
    return { error: String((error as Error).message ?? error) };
  }
}
