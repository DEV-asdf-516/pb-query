import { createDbx, type Dbx, type DbxOptions, type JsvmDbApp } from "./dbx.js";
import { createRecords, type JsvmRecordsApp, type JsvmRecordsAppInput, type RecordsOptions, type SyncRecords } from "./records.js";

/** Both adapters of one app. A transaction needs its own, created from txApp: a write through the outer one hangs there. */
export interface JsvmContext {
  readonly db: Dbx;
  readonly records: SyncRecords;
}

export function createContext(app: JsvmDbApp & JsvmRecordsApp, options?: DbxOptions & RecordsOptions): JsvmContext;
export function createContext(app: JsvmDbApp & JsvmRecordsAppInput, options?: DbxOptions & RecordsOptions): JsvmContext;
export function createContext(app: JsvmDbApp & JsvmRecordsAppInput, options?: DbxOptions & RecordsOptions): JsvmContext {
  return Object.freeze({ db: createDbx(app, options), records: createRecords(app, options) });
}
