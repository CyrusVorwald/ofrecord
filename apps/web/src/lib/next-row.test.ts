import { describe, expect, it } from "vitest";
import { nextRow } from "./next-row";

describe("nextRow", () => {
  it("goes on to the next row, else the one before", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(nextRow(rows, new Set(["b"]))?.id).toBe("c");
    expect(nextRow(rows, new Set(["c"]))?.id).toBe("b");
    expect(nextRow(rows, new Set(["a", "b", "c"]))).toBeUndefined();
  });
});
