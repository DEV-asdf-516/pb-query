import { describe, expect, it } from "vitest";
import { checkMatrix } from "../src/check.js";
import { loadMatrix, type Status } from "../src/load.js";
import { renderReport } from "../src/report.js";

const ID = "sdk.RecordService.getList";

describe("completion gate", () => {
  it("passes the committed matrix, which has no open entry in scope", () => {
    expect(checkMatrix(loadMatrix(), { completionGate: true })).toEqual([]);
  });

  it.each<Status>(["MISSING", "PARTIAL", "UNVERIFIED"])("names an entry that is set back to %s", (status) => {
    const data = loadMatrix();
    const entry = data.matrix.find(({ id }) => id === ID);
    if (entry === undefined) throw new Error(`no matrix entry ${ID}`);
    entry.status = status;
    entry.reason = "set back";
    if (status === "MISSING") entry.dsl = null;
    data.report = renderReport(data);

    expect(checkMatrix(data)).toEqual([]);
    expect(checkMatrix(data, { completionGate: true })).toEqual([{ subject: ID, message: `${ID} is ${status}: set back` }]);
  });
});
