// Minimal stand-in for the published pb-query/jsvm declarations: only the receiver types the rules look at.
export interface JsvmDb {
  newQuery(sql: string): { all(rows: unknown): void; execute(): void };
  select(...columns: string[]): { from(table: string): { all(rows: unknown): void } };
}
export interface JsvmDbx {
  exp(sql: string, params?: Record<string, unknown>): unknown;
}
export interface JsvmDbApp {
  db(): JsvmDb;
}
export interface JsvmRecordsApp {
  findRecordById(collection: string, id: string): unknown;
}
export interface JsvmApp extends JsvmDbApp, JsvmRecordsApp {
  runInTransaction(fn: (txApp: JsvmApp) => void): void;
}
