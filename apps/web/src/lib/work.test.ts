import type { AssignmentListItem } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  around,
  byRequirement,
  deadlineOf,
  filtered,
  filterRows,
  isSelected,
  nextAfter,
  orderRows,
  selectionOf,
  validateWorkSearch,
} from "./work";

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

  it("reads the list's filters and order, with or without a row chosen", () => {
    expect(
      validateWorkSearch({ due: "overdue", ask: "Approval", project: "p1", order: "newest" }),
    ).toEqual({ due: "overdue", ask: "Approval", project: "p1", order: "newest" });
    expect(validateWorkSearch({ case: "c1", requirement: "approval", due: "soon" })).toEqual({
      case: "c1",
      requirement: "approval",
      due: "soon",
    });
    // What names nothing it may be is left out, the deadline order among them, as it is the default.
    expect(
      validateWorkSearch({ due: "tomorrow", ask: "", order: "deadline", view: "snoozed" }),
    ).toEqual({});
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

describe("My work's rows", () => {
  const row = (id: string, requirement: string, onBehalfOf: string | null = null) =>
    ({
      id,
      case_id: "c1",
      requirement_id: requirement,
      on_behalf_of: onBehalfOf,
    }) as AssignmentListItem;
  const shown = (list: AssignmentListItem[]) =>
    byRequirement(list).map((r) => [r.id, r.on_behalf_of]);

  it("shows the reader's own row alone where they are also a delegate on the requirement", () => {
    expect(shown([row("a1", "budget", "ada"), row("a2", "budget"), row("a3", "legal")])).toEqual([
      ["c1/budget", null],
      ["c1/legal", null],
    ]);
  });

  it("shows a delegator's row where the reader is not asked themselves, the first of several", () => {
    expect(shown([row("a1", "budget", "ada"), row("a2", "budget", "sam")])).toEqual([
      ["c1/budget", "ada"],
    ]);
  });

  it("knows a row by its address, so the assignment a take makes is the same row", () => {
    expect(byRequirement([row("a1", "budget")])[0]?.id).toBe(
      byRequirement([row("a9", "budget")])[0]?.id,
    );
  });
});

describe("My work's filters and order", () => {
  const row = (id: string, more: Partial<AssignmentListItem> = {}): AssignmentListItem =>
    ({
      id,
      project_id: "p1",
      requirement_name: "Approval",
      overdue: false,
      due_soon: false,
      since: "2026-10-01T00:00:00.000Z",
      ...more,
    }) as AssignmentListItem;
  const late = row("late", { overdue: true, since: "2026-10-03T00:00:00.000Z" });
  const soon = row("soon", { due_soon: true, requirement_name: "Review" });
  const later = row("later", { project_id: "p2", since: "2026-10-02T00:00:00.000Z" });
  const all = [late, soon, later];

  it("puts each row in one deadline group, overdue before due soon", () => {
    expect(all.map(deadlineOf)).toEqual(["overdue", "soon", "later"]);
    expect(deadlineOf({ overdue: true, due_soon: true })).toBe("overdue");
  });

  it("keeps the rows every filter set keeps, in the order given", () => {
    expect(ids(filterRows(all, {}))).toEqual(["late", "soon", "later"]);
    expect(ids(filterRows(all, { due: "soon" }))).toEqual(["soon"]);
    expect(ids(filterRows(all, { ask: "Approval" }))).toEqual(["late", "later"]);
    expect(ids(filterRows(all, { ask: "Approval", project: "p2" }))).toEqual(["later"]);
    expect(ids(filterRows(all, { due: "overdue", project: "p2" }))).toEqual([]);
  });

  it("says whether any filter is set", () => {
    expect(filtered({})).toBe(false);
    expect(filtered({ due: undefined, order: "newest" })).toBe(false);
    expect(filtered({ project: "p1" })).toBe(true);
  });

  it("orders by deadline as given, else by how long each has waited", () => {
    expect(ids(orderRows(all))).toEqual(["late", "soon", "later"]);
    expect(ids(orderRows(all, "waiting"))).toEqual(["soon", "later", "late"]);
    expect(ids(orderRows(all, "newest"))).toEqual(["late", "later", "soon"]);
    // The rows given are left as they were.
    expect(ids(all)).toEqual(["late", "soon", "later"]);
  });
});
