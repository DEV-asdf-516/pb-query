import { PbQueryError } from "./ast/errors.js";

const DATETIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;

/**
 * PocketBase datetime text (YYYY-MM-DD HH:MM:SS.sssZ, or without milliseconds) as UTC epoch milliseconds. null and ""
 * (an unset date) give null; any other text throws PbQueryError. Results of date/autodate columns stay text otherwise.
 */
export function dateToMs(value: string | null): number | null {
  if (value === null || value === "") return null;
  const match = DATETIME.exec(value);
  if (match === null) throw new PbQueryError(`dateToMs(): ${JSON.stringify(value)} is not a PocketBase datetime`);
  const [year, month, day, hour, minute, second, ms] = match.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number, number, number, number];
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const date = new Date(time);
  const parsed = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
  if (parsed.join() !== [year, month, day, hour, minute, second].join()) {
    throw new PbQueryError(`dateToMs(): ${JSON.stringify(value)} has an out-of-range date or time part`);
  }
  return time;
}
