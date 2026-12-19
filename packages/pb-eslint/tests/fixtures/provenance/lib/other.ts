// A local bundle with its own functions named like the pb-query factories.
export function createContext(app: unknown): { db: unknown; records: unknown } {
  return { db: app, records: app };
}
