import { describe, expect, it } from "vitest";
import { nextRow } from "./next-row";

describe("nextRow", () => {
  it("goes on to the next row, else the one before", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(nextRow(rows, new Set(["b"]))?.id).toBe("c");
    expect(nextRow(rows, new Set(["c"]))?.id).toBe("b");
    expect(nextRow(rows, new Set(["a", "b", "c"]))).toBeUndefined();
  });

  const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
  const gone = (id: string) => new Set([id]);

  it("is the next row shown, else the one before, else none", () => {
    expect(nextRow(rows, gone("b"))?.id).toBe("c");
    expect(nextRow(rows, gone("d"))?.id).toBe("c");
    expect(nextRow([{ id: "a" }], gone("a"))).toBeUndefined();
  });

  it("reads the rows as they are now: it skips rows gone since, and gives the row as it now is", () => {
    const now = [{ id: "a" }, { id: "d", fresh: true }];
    expect(nextRow(rows, gone("b"), now)).toEqual({ id: "d", fresh: true });
    expect(nextRow(rows, gone("d"), [{ id: "a" }])?.id).toBe("a");
    expect(nextRow(rows, gone("b"), [{ id: "b" }])).toBeUndefined();
    expect(nextRow(rows, gone("b"), [])).toBeUndefined();
  });

  it("falls to the first row left when the row was never shown", () => {
    expect(nextRow(rows, gone("x"))?.id).toBe("a");
    expect(nextRow([], gone("x"), [{ id: "x" }, { id: "y" }])?.id).toBe("y");
  });
});
