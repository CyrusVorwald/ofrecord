import { describe, expect, it } from "vitest";
import { groupRuns } from "./list-rows";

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
