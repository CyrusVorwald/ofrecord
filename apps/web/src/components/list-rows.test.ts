import { describe, expect, it } from "vitest";
import { dueDay, groupRuns, selectionRun } from "./list-rows";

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

describe("selectionRun", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("places a run of selected rows at its ends and within, so they draw as one block", () => {
    const selected = new Set(["b", "c", "d"]);
    expect(["b", "c", "d"].map((id) => selectionRun(selected, order, id))).toEqual([
      "first",
      "middle",
      "last",
    ]);
  });

  it("makes a lone selected row its own run, at the list's ends too", () => {
    const selected = new Set(["a", "c", "e"]);
    for (const id of ["a", "c", "e"]) expect(selectionRun(selected, order, id)).toBe("alone");
  });

  it("places nothing for a row not selected", () => {
    expect(selectionRun(new Set(["a"]), order, "b")).toBeUndefined();
  });
});

// A deadline that is a day (business days, or counted from a fact) falls due at the midnight that
// ends the day in the calendar's zone, so `due_at` is the next day's date in UTC; the engine names
// the day itself, and the column names the same day.
describe("dueDay", () => {
  it("is the day a deadline that is a day names, not the next day in UTC", () => {
    expect(dueDay("2026-10-20T00:00:00.000Z", "2026-10-19", "UTC")).toBe("19 Oct");
  });

  it("is the day named in the calendar's own zone, west of UTC", () => {
    expect(dueDay("2026-10-28T04:00:00.000Z", "2026-10-27", "America/New_York")).toBe("27 Oct");
  });

  it("is the day of a deadline that is an instant, as its sentence names it", () => {
    expect(dueDay("2026-10-20T15:00:00.000Z", null, "UTC")).toBe("20 Oct");
  });

  it("is an instant deadline's day in the Organization calendar's zone", () => {
    // 02:00 on 21 October in UTC is 22:00 on the 20th in New York, where the calendar counts.
    expect(dueDay("2026-10-21T02:00:00.000Z", null, "America/New_York")).toBe("20 Oct");
    expect(dueDay(null, null, "UTC")).toBeNull();
  });
});
