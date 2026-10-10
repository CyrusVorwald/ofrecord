import type { ViewRow } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  builtInViews,
  type CasesSearch,
  emptyTitle,
  listInput,
  openView,
  packageFilter,
  sameList,
  searchOf,
  type View,
  validateCasesSearch,
  viewFrom,
  viewOf,
  withoutFilters,
} from "./case-list";

const project = "0190a000-0000-7000-8000-0000000000aa";
const process = "0190a000-0000-7000-8000-0000000000bb";
const actor = "0190a000-0000-7000-8000-0000000000e3";
const party = "0190a000-0000-7000-8000-0000000000f1";

describe("the case list's search", () => {
  it("keeps every value it can read, in list-cases's own names", () => {
    const search = {
      view: "0190a000-0000-7000-8000-00000000e001",
      process_id: process,
      final_state: "approved",
      assignee_actor_id: actor,
      overdue: false,
      party_record_id: party,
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
        party_record_id: "Acme",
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

  it("reads an id in capitals, as the server does, and refuses one of no UUID version", () => {
    expect(validateCasesSearch({ process_id: process.toUpperCase() })).toEqual({
      process_id: process.toUpperCase(),
    });
    expect(validateCasesSearch({ process_id: process.replace("-7000-", "-9000-") })).toEqual({});
  });

  it("reads a search of digits alone, which the address carries as a number, as text", () => {
    expect(validateCasesSearch({ q: 42 })).toEqual({ q: "42" });
  });

  it("names every key, so the router's merge over the raw search drops what it cannot read", () => {
    const raw = {
      sort: "x",
      limit: 999,
      process_id: "notauuid",
      final_state: "bogus",
      q: "q".repeat(101),
    };
    const merged: Record<string, unknown> = { ...raw, ...validateCasesSearch(raw) };
    for (const key of Object.keys(raw)) expect(merged[key]).toBeUndefined();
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

  it("saves a party's cases as a filter of the View, and knows a list whose party differs", () => {
    const acme = validateCasesSearch({ party_record_id: party, final_state: "active" });
    const saved = viewOf(acme);
    expect(saved.definition.filters).toEqual({ party_record_id: party, final_state: "active" });
    expect(searchOf(saved)).toEqual(acme);
    expect(sameList({ final_state: "active" }, searchOf(saved))).toBe(false);
    expect(withoutFilters(acme)).toEqual({});
    expect(listInput(project, acme)).toMatchObject({ party_record_id: party });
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

  it("clears the filters but keeps the View, search, and display, and opens a View by its id", () => {
    expect(
      withoutFilters({
        view: "x",
        q: "a",
        sort: "created",
        direction: "asc",
        group: "process",
        limit: 10,
        final_state: "active",
        overdue: true,
        stage_id: "review",
      }),
    ).toEqual({
      view: "x",
      q: "a",
      sort: "created",
      direction: "asc",
      group: "process",
      limit: 10,
    });
    const filtered: CasesSearch = { final_state: "active" };
    expect(openView("all", filtered)).toEqual(filtered);
    expect(openView("mine", filtered)).toEqual({ view: "mine", final_state: "active" });
    expect(viewOf({ overdue: false }).definition.filters).toEqual({ overdue: false });
  });

  it.each([
    [{ q: "x" }, "active", { kind: "search", title: "No cases match this search" }],
    [{ overdue: true }, "all", { kind: "filters", title: "No cases match these filters" }],
    [{ final_state: "active" }, "active", { kind: "view", title: "No active cases in Purchasing" }],
    [
      { assignee_actor_id: "me", final_state: "active" },
      "mine",
      { kind: "view", title: "Nothing in Purchasing is waiting on you" },
    ],
    [
      { overdue: true, final_state: "active" },
      "overdue",
      { kind: "view", title: "No active case in Purchasing is overdue" },
    ],
    [{}, "all", { kind: "none", title: "No cases yet" }],
  ] as const)("titles an empty list: %o in %s", (search, id, empty) => {
    expect(emptyTitle(search, viewFrom({ view: id }, []), "Purchasing")).toEqual(empty);
  });

  it("titles an empty saved View as the View", () => {
    const saved: View = { id: "e001", name: "Mine", search: {}, row: {} as ViewRow };
    expect(emptyTitle({}, saved, "Purchasing")).toEqual({
      kind: "view",
      title: "No cases match this view",
    });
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

describe("a package of the list's cases", () => {
  it("takes the filters and the search in force, and nothing while none is", () => {
    expect(
      packageFilter(
        validateCasesSearch({ view: "active", final_state: "active", q: "#4", sort: "created" }),
      ),
    ).toEqual({ final_state: "active", q: "4" });
    expect(packageFilter(validateCasesSearch({ party_record_id: party }))).toEqual({
      party_record_id: party,
    });
    expect(packageFilter(validateCasesSearch({ view: "all", group: "process" }))).toBeUndefined();
  });
});
