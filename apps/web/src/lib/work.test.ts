import { describe, expect, it } from "vitest";
import { around, isSelected, nextAfter, selectionOf, validateWorkSearch } from "./work";

const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((row) => row.id);

describe("My work's search", () => {
  it("reads a case and a requirement together, else nothing", () => {
    expect(validateWorkSearch({ case: "c1", requirement: "approval" })).toEqual({
      case: "c1",
      requirement: "approval",
    });
    expect(validateWorkSearch({ case: "c1" })).toEqual({});
    expect(validateWorkSearch({ requirement: "approval" })).toEqual({});
    expect(validateWorkSearch({ case: "", requirement: "approval" })).toEqual({});
    expect(validateWorkSearch({ case: 4, requirement: "approval" })).toEqual({});
    expect(validateWorkSearch({ case: "c1", requirement: "approval", tab: "history" })).toEqual({
      case: "c1",
      requirement: "approval",
    });
  });

  it("reads a document open only beside a row chosen", () => {
    expect(validateWorkSearch({ case: "c1", requirement: "approval", file: "e1" })).toEqual({
      case: "c1",
      requirement: "approval",
      file: "e1",
    });
    expect(validateWorkSearch({ case: "c1", requirement: "approval", file: "" })).toEqual({
      case: "c1",
      requirement: "approval",
    });
    expect(validateWorkSearch({ file: "e1" })).toEqual({});
  });

  it("reads the snoozed view alone, with nothing chosen", () => {
    expect(
      validateWorkSearch({ view: "snoozed", case: "c1", requirement: "approval", file: "e1" }),
    ).toEqual({
      view: "snoozed",
    });
    expect(validateWorkSearch({ view: "later" })).toEqual({});
  });

  it("chooses a row by its case and requirement", () => {
    const row = { case_id: "c1", requirement_id: "approval" };
    expect(selectionOf(row)).toEqual({ case: "c1", requirement: "approval" });
    expect(isSelected(row, selectionOf(row))).toBe(true);
    expect(isSelected(row, { case: "c1", requirement: "budget" })).toBe(false);
    expect(isSelected(row, {})).toBe(false);
  });
});

describe("the row after one done with", () => {
  it("is the next row shown, else the one before, else none", () => {
    expect(nextAfter(rows, "b")?.id).toBe("c");
    expect(nextAfter(rows, "d")?.id).toBe("c");
    expect(nextAfter([{ id: "a" }], "a")).toBeUndefined();
  });

  it("skips rows gone since, and gives the row as it now is", () => {
    const now = [{ id: "a" }, { id: "d", fresh: true }];
    expect(nextAfter(rows, "b", now)).toEqual({ id: "d", fresh: true });
    expect(nextAfter(rows, "d", [{ id: "a" }])?.id).toBe("a");
    expect(nextAfter(rows, "b", [{ id: "b" }])).toBeUndefined();
  });

  it("falls to the first row left when the row was never shown", () => {
    expect(nextAfter(rows, "x")?.id).toBe("a");
    expect(nextAfter([], "x", [{ id: "x" }, { id: "y" }])?.id).toBe("y");
  });
});

describe("the rows read ahead", () => {
  it("are those within two of the row, held within the list", () => {
    expect(ids(around(rows, 0))).toEqual(["a", "b", "c"]);
    expect(ids(around(rows, 2))).toEqual(["a", "b", "c", "d"]);
    expect(ids(around(rows, 3, 1))).toEqual(["c", "d"]);
    expect(around(rows, -1)).toEqual([]);
  });
});
