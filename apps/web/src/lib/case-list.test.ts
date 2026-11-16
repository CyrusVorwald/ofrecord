import type { ViewRow } from "@ofrecord/schemas";
import { builtinViewIds } from "@ofrecord/schemas/view-keys";
import { describe, expect, it } from "vitest";
import {
  bareViewLink,
  builtInViews,
  type CasesSearch,
  chipTreeOf,
  displayOf,
  draftViewName,
  emptyTitle,
  finishedFilter,
  listDefaults,
  listFilter,
  listInput,
  openView,
  outsideInput,
  packageFilter,
  sameList,
  searchEverywhere,
  searchOf,
  treeOf,
  type View,
  validateCasesSearch,
  viewFrom,
  viewKeyOf,
  viewOf,
  withChipTree,
  withoutFilters,
  withTree,
} from "./case-list";
import { parseSearch } from "./search-params";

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
        group: "owner",
        filter: { field: "x", op: "nope" },
        as_of: "yesterday",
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

  it("reads a search of digits alone as the text written, as the router's parseSearch keeps it", () => {
    expect(validateCasesSearch(parseSearch("?q=042"))).toEqual({ q: "042" });
  });

  it("reads every flat filter and drops a value it cannot read, each naming its field and value", () => {
    const at = "2026-10-01T00:00:00.000Z";
    // Each flat filter, a value it reads, one it drops, and the condition it names.
    const flat: [keyof CasesSearch, unknown, unknown, string, unknown][] = [
      ["process_id", process, "nope", "process", [process]],
      ["final_state", "active", "asleep", "state", ["active"]],
      ["assignee_actor_id", "me", "nope", "waiting_on", ["me"]],
      ["waiting_on_role", "Approver", "", "waiting_on", ["role:Approver"]],
      ["no_one_able", true, false, "no_one_able", true],
      ["started_by", actor, "nope", "started_by", [actor]],
      ["following", false, "yes", "following", false],
      ["overdue", true, "yes", "overdue", true],
      ["delivery_failed", true, false, "delivery_failed", true],
      ["party_record_id", party, "nope", "party", [party]],
      ["stage_id", "review", "", "stage", ["review"]],
      ["requirement_id", "approve", "", "open_requirement", ["approve"]],
      ["milestone_id", "funded", "", "milestone", ["funded"]],
      ["started_until", at, "soon", "started", at],
    ];
    for (const [key, value, refused, field, named] of flat) {
      expect(validateCasesSearch({ [key]: value })[key]).toBe(value);
      expect(validateCasesSearch({ [key]: refused })[key]).toBeUndefined();
      expect(treeOf({ [key]: value })).toEqual(expect.objectContaining({ field, value: named }));
    }
    expect(validateCasesSearch({ started_from: at }).started_from).toBe(at);
    expect(treeOf({ started_from: at })).toEqual({
      not: { field: "started", op: "before", value: at },
    });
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

describe("a View's key", () => {
  it("names each built-in View from the closed list the contract holds, and a saved one by id", () => {
    expect(builtInViews.map((v) => v.id).sort()).toEqual([...builtinViewIds].sort());
    expect(builtInViews.map(viewKeyOf)).toContain("builtin:delivery-failed");
    const row = { id: "0190a000-0000-7000-8000-0000000000a1" } as ViewRow;
    expect(viewKeyOf({ id: row.id, name: "Mine", search: {}, row })).toBe(`view:${row.id}`);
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

  it("turns the list into a definition and back, the search aside, its filter one tree", () => {
    const saved = viewOf(search);
    expect(saved).toEqual({
      process_id: process,
      definition: {
        filter: {
          and: [
            { field: "state", op: "any_of", value: ["active"] },
            { field: "waiting_on", op: "any_of", value: ["me"] },
            { field: "stage", op: "any_of", value: ["review"] },
          ],
        },
        ...listDefaults,
        sort: "created",
        group: "process",
      },
    });
    const { q: _q, sort: _s, group: _g, ...filters } = search;
    expect(searchOf(saved)).toEqual(filters);
    expect(viewOf(searchOf(saved), displayOf(search))).toEqual(saved);
  });

  it("carries an Attribute's condition as filter beside the flat names, and reads both as one tree", () => {
    const amount = { field: "attribute:amount", op: "more_than", value: 10 } as const;
    const tree = treeOf({ final_state: "active", filter: amount });
    expect(tree).toEqual({ and: [{ field: "state", op: "any_of", value: ["active"] }, amount] });
    expect(withTree({ view: "x", q: "a" }, tree)).toEqual({
      view: "x",
      q: "a",
      final_state: "active",
      filter: amount,
    });
    expect(listInput(project, { filter: amount, final_state: "active" })).toMatchObject({
      final_state: "active",
      filter: amount,
    });
  });

  it("keeps a Started condition the flat name cannot carry in the filter", () => {
    // Relative, or a day: the flat name holds an instant alone, so the condition stays whole.
    const relative = { field: "started", op: "before", value: "-P30D" } as const;
    expect(withTree({}, relative).filter).toEqual(relative);
    const day = { not: { field: "started", op: "before", value: "2026-10-05" } } as const;
    expect(withTree({}, day).filter).toEqual(day);
    // An instant is still the flat name.
    expect(
      withTree({}, { field: "started", op: "before", value: "2026-10-12T04:00:00.000Z" }),
    ).toMatchObject({ started_until: "2026-10-12T04:00:00.000Z", filter: undefined });
  });

  // list-cases takes started_from and started_until as instants alone (quality web-16 review M1).
  const relative = { field: "started", op: "before", value: "-P30D" } as const;
  const day = { not: { field: "started", op: "before", value: "2026-10-05" } } as const;

  it("reads a Started condition the flat name cannot carry as a condition of the list", () => {
    for (const condition of [relative, day]) {
      const read = listFilter(project, withTree({}, condition));
      expect(read).not.toHaveProperty("started_until");
      expect(read).not.toHaveProperty("started_from");
      expect(read.filter).toEqual(condition);
    }
  });

  it("packages a Started condition the flat name cannot carry as a condition", () => {
    for (const condition of [relative, day])
      expect(packageFilter(withTree({}, condition))).toEqual({ filter: condition });
  });

  it("keeps any condition whose flat name cannot read its value, a record's among them", () => {
    const record = { field: "record", op: "any_of", value: [party] } as const;
    expect(withTree({}, record).filter).toEqual(record);
    const noOneIsFalse = { field: "no_one_able", op: "is", value: false } as const;
    expect(withTree({}, noOneIsFalse).filter).toEqual(noOneIsFalse);
  });

  it("carries the open step and the milestone as flat names to the list and a package", () => {
    const search: CasesSearch = { requirement_id: "budget", milestone_id: "approved" };
    expect(listInput(project, search)).toMatchObject({
      requirement_id: "budget",
      milestone_id: "approved",
    });
    expect(packageFilter(search)).toEqual({ requirement_id: "budget", milestone_id: "approved" });
  });

  it("names the stage, the open step, the milestone and the start dates by condition chips", () => {
    expect(chipTreeOf({ requirement_id: "budget", milestone_id: "approved" })).toEqual({
      and: [
        { field: "open_requirement", op: "any_of", value: ["budget"] },
        { field: "milestone", op: "any_of", value: ["approved"] },
      ],
    });
    const search: CasesSearch = {
      view: "x",
      process_id: process,
      stage_id: "review",
      requirement_id: "budget",
      milestone_id: "approved",
      started_from: "2026-10-05T04:00:00.000Z",
      filter: { field: "title", op: "contains", value: "Desk" },
    };
    const tree = chipTreeOf(search);
    const stage = { field: "stage", op: "any_of", value: ["review"] } as const;
    const step = { field: "open_requirement", op: "any_of", value: ["budget"] } as const;
    const milestone = { field: "milestone", op: "any_of", value: ["approved"] } as const;
    const started = {
      not: { field: "started", op: "before", value: "2026-10-05T04:00:00.000Z" },
    } as const;
    const title = { field: "title", op: "contains", value: "Desk" } as const;
    expect(tree).toEqual({ and: [title, stage, step, milestone, started] });
    // The chips' tree written back is the search as it was.
    expect(withChipTree(search, tree)).toEqual(validateCasesSearch({ ...search }));
    // Clearing the open step's chip keeps every other filter, a control's and a chip's alike.
    const { requirement_id: _step, ...rest } = search;
    expect(withChipTree(search, { and: [title, stage, milestone, started] })).toEqual(
      validateCasesSearch({ ...rest }),
    );
  });

  it("keeps finished cases as the display says, joined to the filter", () => {
    expect(finishedFilter("all")).toBeUndefined();
    expect(finishedFilter("none")).toEqual({ field: "state", op: "any_of", value: ["active"] });
    expect(listInput(project, {}, { ...listDefaults, finished: "past_week" }).filter).toEqual({
      or: [
        { field: "state", op: "any_of", value: ["active"] },
        { field: "finished", op: "after", value: "-P7D" },
      ],
    });
  });

  it("saves a party's cases as a condition of the View, and knows a list whose party differs", () => {
    const acme = validateCasesSearch({ party_record_id: party, final_state: "active" });
    const saved = viewOf(acme);
    expect(saved.definition.filter).toEqual({
      and: [
        { field: "state", op: "any_of", value: ["active"] },
        { field: "party", op: "any_of", value: [party] },
      ],
    });
    expect(searchOf(saved)).toEqual(acme);
    expect(sameList({ final_state: "active" }, searchOf(saved))).toBe(false);
    expect(withoutFilters(acme)).toEqual({});
    expect(listInput(project, acme)).toMatchObject({ party_record_id: party });
  });

  it("knows a list changed from its View by its filter alone, not by its search or display", () => {
    const view = searchOf(viewOf(search));
    expect(sameList({ ...search, view: "0190a000-0000-7000-8000-00000000e001" }, view)).toBe(true);
    expect(sameList({ ...search, q: "Contoso" }, view)).toBe(true);
    expect(sameList({ ...search, overdue: true }, view)).toBe(false);
    const { group: _group, ...ungrouped } = search;
    expect(sameList(ungrouped, view)).toBe(true);
    const active = builtInViews.find((v) => v.id === "active");
    expect(sameList({ view: "active", final_state: "active" }, active?.search ?? {})).toBe(true);
  });

  it("finds the View a list came from, and reads one it no longer knows as All", () => {
    expect(viewFrom({ view: "overdue" }, []).name).toBe("Overdue");
    expect(viewFrom({ view: "0190a000-0000-7000-8000-00000000e009" }, []).id).toBe("all");
    expect(viewFrom({}, []).id).toBe("all");
  });

  it("clears the filters but keeps the View, search, instant, and display, and opens a View by its id", () => {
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
        as_of: "2026-10-01T00:00:00.000Z",
        filter: { field: "attribute:amount", op: "is_empty" },
      }),
    ).toEqual({
      view: "x",
      q: "a",
      sort: "created",
      direction: "asc",
      group: "process",
      as_of: "2026-10-01T00:00:00.000Z",
      limit: 10,
    });
    const filtered: CasesSearch = { final_state: "active" };
    expect(openView("all", filtered)).toEqual(filtered);
    expect(openView("mine", filtered)).toEqual({ view: "mine", final_state: "active" });
    expect(viewOf({ overdue: false }).definition.filter).toEqual({
      field: "overdue",
      op: "is",
      value: false,
    });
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

describe("a link that names a View alone (CL-7)", () => {
  it("opens the View's own list, keeping the link's search and display", () => {
    expect(
      bareViewLink(validateCasesSearch({ view: "mine", q: "Lumen", sort: "due" }), []),
    ).toEqual(
      validateCasesSearch({
        view: "mine",
        assignee_actor_id: "me",
        final_state: "active",
        q: "Lumen",
        sort: "due",
      }),
    );
    expect(bareViewLink(validateCasesSearch({ view: "started" }), [])).toMatchObject({
      view: "started",
      started_by: "me",
    });
  });

  it("leaves a link that says more, All, and a View it does not know", () => {
    expect(bareViewLink(validateCasesSearch({ view: "mine", overdue: true }), [])).toBeNull();
    expect(bareViewLink(validateCasesSearch({ view: "mine", filter: { and: [] } }), [])).toBeNull();
    expect(bareViewLink(validateCasesSearch({ view: "all" }), [])).toBeNull();
    expect(bareViewLink(validateCasesSearch({ view: "gone" }), [])).toBeNull();
  });

  it("reads the new flat filters, and nothing else in their place", () => {
    expect(
      validateCasesSearch({ no_one_able: true, started_by: "me", following: false }),
    ).toMatchObject({ no_one_able: true, started_by: "me", following: false });
    expect(validateCasesSearch({ no_one_able: "yes", started_by: "x" })).toMatchObject({
      no_one_able: undefined,
      started_by: undefined,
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

describe("draftViewName (RL-8)", () => {
  it("names a View by what its filter adds, two phrases at most, else by its search", () => {
    expect(draftViewName(["Waiting on Ada Approver"])).toBe("Waiting on Ada Approver");
    expect(draftViewName(["Overdue", "Vendor contains north"])).toBe(
      "Overdue, Vendor contains north",
    );
    expect(draftViewName(["Overdue", "Urgent is yes", "Category is Software"])).toBe(
      "Overdue, Urgent is yes and 1 more",
    );
    expect(draftViewName([], " desk ")).toBe("Matching “desk”");
    expect(draftViewName([])).toBe("");
  });

  it("cuts a long draft at a word", () => {
    const long = draftViewName([
      "Title contains a very long phrase that goes on and on and on past it",
    ]);
    expect(long).toBe("Title contains a very long phrase that goes on and on and…");
  });
});

describe("searchEverywhere (RL-19)", () => {
  it("is the search alone over every case, while one is typed in a View that filters", () => {
    expect(
      searchEverywhere(
        { q: "desk", final_state: "active", view: "active" },
        { final_state: "active" },
      ),
    ).toEqual({ q: "desk" });
    expect(
      searchEverywhere({ q: "desk", as_of: "2026-10-01T00:00:00.000Z" }, { overdue: true }),
    ).toEqual({ q: "desk", as_of: "2026-10-01T00:00:00.000Z" });
    expect(searchEverywhere({ final_state: "active" }, { final_state: "active" })).toBeUndefined();
    expect(searchEverywhere({ q: "desk" }, {})).toBeUndefined();
  });
});

describe("outsideInput (RL-19; review S5, N13)", () => {
  it("carries only the search, the instant and All's finished cases, never a grouping, columns or order", () => {
    expect(
      outsideInput(
        "p",
        { q: "Case 4", as_of: "2026-10-01T00:00:00.000Z", group: "final_state", sort: "due" },
        { final_state: "active" },
        "none",
      ),
    ).toEqual({
      project_id: "p",
      q: "4",
      as_of: "2026-10-01T00:00:00.000Z",
      filter: { field: "state", op: "any_of", value: ["active"] },
      limit: 1,
    });
    expect(outsideInput("p", { q: "desk" }, { overdue: true }, "all")).toEqual({
      project_id: "p",
      q: "desk",
      limit: 1,
    });
    expect(outsideInput("p", { q: "desk" }, {}, "all")).toBeUndefined();
  });
});

describe("bareViewLink with a saved View (review re-check)", () => {
  it("keeps the link's search over the saved View's filter", () => {
    const row = {
      id: "0190a000-0000-7000-8000-00000000e009",
      process_id: null,
      definition: { filter: { field: "overdue", op: "is", value: true } },
    } as unknown as ViewRow;
    expect(bareViewLink({ view: row.id, q: "north" }, [row])).toMatchObject({
      view: row.id,
      q: "north",
      overdue: true,
    });
  });
});
