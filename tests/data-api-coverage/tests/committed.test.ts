import { describe, expect, it } from "vitest";
import { checkMatrix } from "../src/check.js";
import { loadMatrix } from "../src/load.js";

describe("committed support matrix", () => {
  it("passes every check without the completion gate", () => {
    expect(checkMatrix(loadMatrix())).toEqual([]);
  });

  it("names every open entry, and nothing else, with the completion gate", () => {
    const data = loadMatrix();
    const open = data.matrix.filter(({ status }) => status !== "SUPPORTED_VERIFIED" && status !== "OUT_OF_SCOPE").map(({ id }) => id);

    expect(checkMatrix(data, { completionGate: true }).map(({ subject }) => subject)).toEqual(open);
  });
});
