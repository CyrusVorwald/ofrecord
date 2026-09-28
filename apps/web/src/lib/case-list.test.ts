import { describe, expect, it } from "vitest";
import {
  builtInViews,
  listInput,
  sameList,
  searchOf,
  validateCasesSearch,
  viewFrom,
  viewOf,
} from "./case-list";

const project = "0190a000-0000-7000-8000-0000000000aa";
const process = "0190a000-0000-7000-8000-0000000000bb";
const actor = "0190a000-0000-7000-8000-0000000000e3";

describe("the case list's search", () => {
  it("keeps every value it can read, in list-cases's own names", () => {
    const search = {
      view: "0190a000-0000-7000-8000-00000000e001",
      process_id: process,
      final_state: "approved",
      assignee_actor_id: actor,
      overdue: false,
      q: "Northwind",
      stage_id: "review",
      requirement_id: "budget",
      milestone_id: "reviewed",
      started_from: "2026-09-01T00:00:00.000Z",
      started_until: "2026-10-01T00:00:00.000Z",
      sort: "created",
      direction: "asc",
      group: "final_state",
      limit: 2,
    };
    expect(validateCasesSearch(search)).toEqual(search);
  });

  it("falls back to a value's absence when it cannot read it", () => {
    expect(
      validateCasesSearch({
        view: 4,
        process_id: "not-an-id",
        final_state: "finished",
        assignee_actor_id: "someone",
        overdue: "yes",
        q: "x".repeat(101),
        stage_id: "",
        started_from: "30 September",
        sort: "priority",
        direction: "sideways",
        group: "stage",
        limit: 500,
      }),
    ).toEqual({});
  });

  it("leaves the defaults out: last changed first, no grouping, 50 a page", () => {
    expect(
      validateCasesSearch({ sort: "updated", direction: "desc", group: "none", limit: 50 }),
    ).toEqual({});
  });

  it("reads a search of digits alone, which the address carries as a number, as text", () => {
    expect(validateCasesSearch({ q: 42 })).toEqual({ q: "42" });
  });
});

describe("a View and the list", () => {
  const search = validateCasesSearch({
    process_id: process,
    final_state: "active",
    assignee_actor_id: "me",
    stage_id: "review",
    q: "Northwind",
    sort: "created",
    group: "process",
  });

  it("turns the list into a definition and back, the search aside and every column saved", () => {
    const saved = viewOf(search);
    expect(saved).toEqual({
      process_id: process,
      definition: {
        filters: { final_state: "active", assignee_actor_id: "me", stage_id: "review" },
        sort: "created",
        direction: "desc",
        group: "process",
        columns: expect.arrayContaining(["number", "title"]),
      },
    });
    const { q: _q, ...list } = search;
    expect(searchOf(saved)).toEqual(list);
    expect(viewOf(searchOf(saved))).toEqual(saved);
  });

  it("knows a list changed from its View, whichever View each names, and not by its search", () => {
    const view = searchOf(viewOf(search));
    expect(sameList({ ...search, view: "0190a000-0000-7000-8000-00000000e001" }, view)).toBe(true);
    expect(sameList({ ...search, q: "Contoso" }, view)).toBe(true);
    expect(sameList({ ...search, overdue: true }, view)).toBe(false);
    const { group: _group, ...ungrouped } = search;
    expect(sameList(ungrouped, view)).toBe(false);
    const active = builtInViews.find((v) => v.id === "active");
    expect(sameList({ view: "active", final_state: "active" }, active?.search ?? {})).toBe(true);
  });

  it("finds the View a list came from, and reads one it no longer knows as All", () => {
    expect(viewFrom({ view: "overdue" }, []).name).toBe("Overdue");
    expect(viewFrom({ view: "0190a000-0000-7000-8000-00000000e009" }, []).id).toBe("all");
    expect(viewFrom({}, []).id).toBe("all");
  });
});

describe("the list's read", () => {
  it("is the search as it stands, with the defaults it leaves out", () => {
    expect(
      listInput(project, {
        view: "mine",
        assignee_actor_id: "me",
        overdue: true,
        q: "12",
        started_from: "2026-09-01T00:00:00.000Z",
      }),
    ).toEqual({
      project_id: project,
      assignee_actor_id: "me",
      overdue: true,
      q: "12",
      started_from: "2026-09-01T00:00:00.000Z",
      sort: "updated",
      direction: "desc",
      group: "none",
      limit: 50,
    });
    expect(listInput(project, { limit: 2, sort: "created" })).toMatchObject({
      limit: 2,
      sort: "created",
      direction: "desc",
    });
  });

  it("reads a case's number however it is typed, and other text as it is", () => {
    const q = (text: string) => listInput(project, { q: text }).q;
    for (const typed of ["Case 4", "case 4", "#4", " #4 ", "CASE4", "4"])
      expect(q(typed)).toBe("4");
    expect(q("case study")).toBe("case study");
    expect(q("Case 4 laptops")).toBe("Case 4 laptops");
    expect(q("#4b")).toBe("#4b");
  });
});
