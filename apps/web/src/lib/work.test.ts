import type { AssignmentListItem } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  around,
  assignmentMeets,
  byCheckGroup,
  byRequirement,
  caseTogether,
  checkGroupNames,
  checkGroupOf,
  deadlineOf,
  filtered,
  heldInPlace,
  isSelected,
  nextAfter,
  noFilters,
  patched,
  selectionOf,
  sinceLastLook,
  validateWorkSearch,
  workParams,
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
      validateWorkSearch({
        due: "overdue",
        ask: "Approval",
        project: "p1",
        process: "pr1",
        order: "newest",
      }),
    ).toEqual({ due: "overdue", ask: "Approval", project: "p1", process: "pr1", order: "newest" });
    expect(validateWorkSearch({ case: "c1", requirement: "approval", due: "due_soon" })).toEqual({
      case: "c1",
      requirement: "approval",
      due: "due_soon",
    });
    // What names nothing it may be is left out, the deadline order among them, as it is the default.
    expect(
      validateWorkSearch({ due: "soon", ask: "", process: "", order: "deadline", view: "snoozed" }),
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
      status: "open",
      assignee_actor_id: null,
      project_id: "p1",
      process_id: "pr1",
      requirement_name: "Approval",
      overdue: false,
      due_soon: false,
      since: "2026-10-01T00:00:00.000Z",
      ...more,
    }) as AssignmentListItem;
  const late = row("late", { overdue: true, assignee_actor_id: "me" });
  const soon = row("soon", { due_soon: true, requirement_name: "Review" });
  const later = row("later", { project_id: "p2", process_id: "pr2" });
  const all = [late, soon, later];

  it("puts each row in one deadline group, overdue before due soon", () => {
    expect(all.map(deadlineOf)).toEqual(["overdue", "due_soon", "later"]);
    expect(deadlineOf({ overdue: true, due_soon: true })).toBe("overdue");
  });

  it("asks the server for the filters and order the address names", () => {
    expect(workParams({})).toEqual({ mine: true, sort: "due", limit: 25 });
    expect(workParams({ order: "waiting" })).toMatchObject({ sort: "opened" });
    expect(workParams({ order: "newest" })).toMatchObject({ sort: "opened", direction: "desc" });
    expect(workParams({ due: "due_soon", ask: "Review", project: "p1", process: "pr1" })).toEqual({
      mine: true,
      sort: "due",
      due: "due_soon",
      requirement_name: "Review",
      project_id: "p1",
      process_id: "pr1",
      limit: 25,
    });
  });

  it("judges a held row by every filter the server applies", () => {
    const kept = (params: Parameters<typeof assignmentMeets>[0]) =>
      ids(all.filter((r) => assignmentMeets(params, r)));
    expect(kept({})).toEqual(["late", "soon", "later"]);
    expect(kept({ due: "due_soon" })).toEqual(["soon"]);
    expect(kept({ due: "later" })).toEqual(["later"]);
    expect(kept({ requirement_name: "Approval" })).toEqual(["late", "later"]);
    expect(kept({ requirement_name: "Approval", project_id: "p2" })).toEqual(["later"]);
    expect(kept({ process_id: "pr2" })).toEqual(["later"]);
    expect(kept({ due: "overdue", process_id: "pr2" })).toEqual([]);
    expect(kept({ whose: "named" })).toEqual(["late"]);
    expect(kept({ whose: "shared" })).toEqual(["soon", "later"]);
    expect(assignmentMeets({}, row("done", { status: "completed" }))).toBe(false);
  });

  it("says whether any filter is set", () => {
    expect(filtered({})).toBe(false);
    expect(filtered({ due: undefined, order: "newest" })).toBe(false);
    expect(filtered({ project: "p1" })).toBe(true);
    expect(filtered({ process: "pr1" })).toBe(true);
    expect(filtered({ whose: "shared" })).toBe(true);
    expect(validateWorkSearch({ whose: "shared" })).toEqual({ whose: "shared" });
    expect(validateWorkSearch({ whose: "theirs" })).toEqual({});
    expect(workParams({ whose: "named" })).toMatchObject({ whose: "named" });
  });

  it("clears every filter that filtered reads, and nothing else", () => {
    expect(filtered(noFilters)).toBe(false);
    const set = {
      due: "overdue",
      whose: "shared",
      ask: "approval",
      project: "p1",
      process: "pr1",
    } as const;
    for (const [k, value] of Object.entries(set)) expect(filtered({ [k]: value })).toBe(true);
    expect(Object.keys(noFilters).sort()).toEqual(Object.keys(set).sort());
    expect(filtered({ ...set, order: "newest", ...noFilters })).toBe(false);
    expect(patched({ ...set, order: "newest" }, noFilters)).toEqual({ order: "newest" });
  });
});

describe("a row the reader is reading, held in place", () => {
  const r = (id: string) => ({ id });
  it("stays where it was among the rows still listed, until the reader moves on", () => {
    const before = [r("a"), r("b"), r("c"), r("d")];
    expect(heldInPlace([r("a"), r("c"), r("d")], r("b"), before).map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(heldInPlace([r("b"), r("c")], r("a"), before).map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(heldInPlace([r("a")], r("d"), before).map((x) => x.id)).toEqual(["a", "d"]);
  });
  it("leaves the rows as they are when the row is still listed", () => {
    const now = [r("a"), r("b")];
    expect(heldInPlace(now, r("b"), now)).toBe(now);
  });
});

describe("what the checks found (wave 7, IW-3)", () => {
  const checks = (
    concerns: number,
    unsettled: number,
    clear: number,
    running = 0,
    set_up = true,
  ) => ({ concerns, unsettled, clear, running, set_up });
  it("puts a row in the worst group its checks found, a concern before not sure, and none ran last", () => {
    expect(checkGroupOf(checks(1, 1, 1))).toBe("concern");
    expect(checkGroupOf(checks(0, 2, 1))).toBe("unsettled");
    expect(checkGroupOf(checks(0, 0, 3))).toBe("clear");
    // A check still running keeps a row out of "found nothing".
    expect(checkGroupOf(checks(0, 0, 3, 1))).toBe("running");
    expect(checkGroupOf(checks(0, 0, 0))).toBe("awaited");
    expect(checkGroupOf(checks(0, 0, 0, 0, false))).toBe("none");
  });
  it("keeps the deadline order inside each group", () => {
    const found = {
      a: checks(0, 0, 0, 0, false),
      b: checks(1, 0, 0),
      c: checks(0, 0, 1),
      d: checks(2, 0, 0),
    };
    const rows = (["a", "b", "c", "d"] as const).map((id) => ({ id }));
    expect(ids(byCheckGroup(rows, (r) => found[r.id]))).toEqual(["b", "d", "c", "a"]);
    // A row whose signals are not read yet has no check results to group by.
    expect(checkGroupOf(undefined)).toBe("none");
  });
  it("never names a group as ready or approved", () => {
    for (const name of Object.values(checkGroupNames))
      expect(name).not.toMatch(/ready|approv|safe|pass/i);
  });
  it("reads the grouping only while ordered by deadline", () => {
    expect(validateWorkSearch({ grouping: "checks" })).toEqual({ grouping: "checks" });
    expect(validateWorkSearch({ grouping: "checks", order: "newest" })).toEqual({
      order: "newest",
    });
    expect(validateWorkSearch({ grouping: "other" })).toEqual({});
  });
});

describe("new or changed since the last look (wave 7, OWN-1)", () => {
  const row = { since: "2026-10-20T09:00:00.000Z", changed_at: "2026-10-21T09:00:00.000Z" };
  it("marks a row opened after the last look new, one changed after it changed, and nothing on a first visit", () => {
    expect(sinceLastLook(row, "2026-10-19T00:00:00.000Z")).toBe("new");
    expect(sinceLastLook(row, "2026-10-20T12:00:00.000Z")).toBe("changed");
    expect(sinceLastLook(row, "2026-10-21T12:00:00.000Z")).toBeUndefined();
    expect(sinceLastLook(row, null)).toBeUndefined();
  });
});

describe("a case's rows together (IW-6)", () => {
  const r = (id: string, case_id: string, group = "overdue") => ({ id, case_id, group });
  const order = (list: { id: string }[]) => list.map((row) => row.id);

  it("moves a case's later rows up under its first, inside its group", () => {
    const rows = [r("8a", "c8"), r("10", "c10"), r("8b", "c8"), r("3a", "c3"), r("3b", "c3")];
    expect(order(caseTogether(rows, (row) => row.group))).toEqual(["8a", "8b", "10", "3a", "3b"]);
  });

  it("never moves a row across a group", () => {
    const rows = [r("8a", "c8"), r("10", "c10"), r("8b", "c8", "later")];
    expect(order(caseTogether(rows, (row) => row.group))).toEqual(["8a", "10", "8b"]);
  });

  it("treats a list without groups as one", () => {
    expect(order(caseTogether([r("a", "x"), r("b", "y"), r("c", "x")]))).toEqual(["a", "c", "b"]);
  });
});
