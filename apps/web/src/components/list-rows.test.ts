import { describe, expect, it } from "vitest";
import { groupRuns, selectionMarks } from "./list-rows";

describe("groupRuns", () => {
  const key = (row: { group: string }) => row.group;

  it("puts rows in runs of one key, in the order shown", () => {
    const rows = [
      { id: 1, group: "a" },
      { id: 2, group: "a" },
      { id: 3, group: "b" },
    ];
    expect(groupRuns(rows, key)).toEqual([
      { key: "a", rows: [rows[0], rows[1]] },
      { key: "b", rows: [rows[2]] },
    ]);
  });

  it("starts a new run each time the key changes, though it was seen before", () => {
    const runs = groupRuns([{ group: "a" }, { group: "b" }, { group: "a" }], key);
    expect(runs.map((run) => run.key)).toEqual(["a", "b", "a"]);
  });

  it("has no runs for no rows", () => {
    expect(groupRuns([], key)).toEqual([]);
  });
});

describe("selectionMarks", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("marks a run of selected rows at either end, so they draw as one block", () => {
    const selected = new Set(["b", "c", "d"]);
    expect(selectionMarks(selected, order, "b")).toEqual({
      "data-selected": "true",
      "data-first-selected": "",
      "data-last-selected": undefined,
    });
    expect(selectionMarks(selected, order, "c")).toEqual({
      "data-selected": "true",
      "data-first-selected": undefined,
      "data-last-selected": undefined,
    });
    expect(selectionMarks(selected, order, "d")).toEqual({
      "data-selected": "true",
      "data-first-selected": undefined,
      "data-last-selected": "",
    });
  });

  it("makes a lone selected row both ends, at the list's ends too", () => {
    const selected = new Set(["a", "c", "e"]);
    for (const id of ["a", "c", "e"])
      expect(selectionMarks(selected, order, id)).toEqual({
        "data-selected": "true",
        "data-first-selected": "",
        "data-last-selected": "",
      });
  });

  it("marks nothing on a row not selected", () => {
    expect(selectionMarks(new Set(["a"]), order, "b")).toEqual({});
  });
});
