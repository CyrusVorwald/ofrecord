import { describe, expect, it } from "vitest";
import { commandScore, rankGroups, startsWords } from "./command-score.ts";

// cmdk's filtering tests (test/basic, test/group, test/numeric) as scores, and the orderings the
// constants in command-score.ts are chosen for.

describe("commandScore", () => {
  it("scores the whole string typed in order as 1, and no match as 0", () => {
    expect(commandScore("Item", "Item")).toBe(1);
    expect(commandScore("Item", "x")).toBe(0);
  });

  it("matches an item by its keywords", () => {
    expect(commandScore("Item", "key", ["key"])).toBeGreaterThan(0);
    expect(commandScore("Value", "key")).toBe(0);
  });

  it("filters numeric and non-numeric queries alike", () => {
    expect(commandScore("foo.bar112.value", "112")).toBeGreaterThan(0);
    expect(commandScore("removed", "112")).toBe(0);
    expect(commandScore("foo.bar112.value", "bar")).toBeGreaterThan(0);
    expect(commandScore("removed", "bar")).toBe(0);
  });

  it("ranks a complete match above a longer one", () => {
    expect(commandScore("html", "html")).toBeGreaterThan(commandScore("html5", "html"));
  });

  it("ranks fewer skipped characters higher", () => {
    expect(commandScore("bad", "bd")).toBeGreaterThan(commandScore("bard", "bd"));
  });

  it("ranks a match in the same case higher", () => {
    expect(commandScore("HTML", "HM")).toBeGreaterThan(commandScore("haml", "HM"));
  });

  it("ranks a match in order above a transposition, and still finds the transposition", () => {
    expect(commandScore("ouch", "uc")).toBeGreaterThan(commandScore("curtain", "uc"));
    expect(commandScore("curtain", "uc")).toBeGreaterThan(0);
  });

  it("ranks the start of a word above the middle of one, and after a space above after a slash", () => {
    const start = commandScore("Budget review", "re");
    expect(start).toBeGreaterThan(commandScore("Budget pre", "re"));
    expect(start).toBeGreaterThan(commandScore("Budget/review", "re"));
  });

  it("treats spaces and hyphens in the query and the string alike", () => {
    expect(commandScore("multi-select", "multi select")).toBeCloseTo(1, 3);
  });
});

describe("rankGroups", () => {
  const groups = [
    { value: "Animals", items: [{ label: "Giraffe" }, { label: "Chicken" }] },
    { value: "Letters", items: [{ label: "A" }, { label: "B" }, { label: "Z" }] },
  ];

  it("keeps every item for an empty query, and no empty group", () => {
    expect(rankGroups(groups, "  ")).toEqual(groups);
    expect(rankGroups([...groups, { value: "Numbers", items: [] }], "")).toEqual(groups);
  });

  it("leaves out a group none of whose items match", () => {
    expect(rankGroups(groups, "z").map((g) => g.value)).toEqual(["Letters"]);
  });

  it("orders a group's items best first, and the groups by their best item", () => {
    const ranked = rankGroups(
      [
        { value: "Order", items: [{ label: "Order: Started, newest first" }] },
        { value: "Cases", items: [{ label: "Case 4 Demo" }, { label: "Case 12 Mouse" }] },
        { value: "Go to", items: [{ label: "Overdue" }, { label: "New case" }] },
      ],
      "new",
    );
    expect(ranked.map((g) => g.value)).toEqual(["Go to", "Order"]);
    expect(ranked[0]?.items.map((i) => i.label)).toEqual(["New case"]);
    const mo = rankGroups(
      [{ value: "Cases", items: [{ label: "Case 4 Demo" }, { label: "Case 12 Mouse" }] }],
      "mo",
    );
    expect(mo[0]?.items.map((i) => i.label)).toEqual(["Case 12 Mouse", "Case 4 Demo"]);
  });

  it("keeps a group found elsewhere as it is, even empty", () => {
    const found = { value: "Matching cases", unfiltered: true, items: [{ label: "Case 4" }] };
    const waiting = { value: "Matching cases", unfiltered: true, items: [] };
    // "A" starts a word; "Giraffe" holds an a only inside one, so it follows what was found.
    expect(rankGroups([found, ...groups], "a").map((g) => g.value)).toEqual([
      "Letters",
      "Matching cases",
      "Animals",
    ]);
    expect(rankGroups([...groups, found], "#4")).toEqual([found]);
    expect(rankGroups([waiting], "")).toEqual([waiting]);
  });

  it("puts a case found by its words above a command that matches by scattered letters (D-8)", () => {
    const filters = {
      value: "Filter and display",
      items: [
        {
          label: "From: Jonah Whitlock of Quillon County Youth Works",
          keywords: ["filter"],
          strict: true,
        },
      ],
    };
    const go = {
      value: "Go to",
      items: [{ label: "Cases in Purchasing" }, { label: "Courier pool" }],
    };
    const found = {
      value: "Matching cases",
      unfiltered: true,
      items: [{ label: "Case 15", keywords: ["Courier account"] }],
    };
    const search = { value: "Search", unfiltered: true, trailing: true, items: [{ label: "All" }] };
    expect(rankGroups([filters, go, found, search], "courier").map((g) => g.value)).toEqual([
      "Go to",
      "Matching cases",
      "Search",
    ]);
    // Held as the reader moved the highlight, the order stays; what arrives after comes below it,
    // below a trailing group too, so no row moves under the highlight.
    const held = ["Go to", "Search"];
    expect(rankGroups([filters, go, found, search], "courier", held).map((g) => g.value)).toEqual([
      "Go to",
      "Search",
      "Matching cases",
    ]);
    expect(
      rankGroups([filters, go, found, search], "courier", [
        "Matching cases",
        "Go to",
        "Search",
      ]).map((g) => g.value),
    ).toEqual(["Matching cases", "Go to", "Search"]);
    // A filter matches by the start of its value's words, as typed for it.
    expect(rankGroups([filters, found, search], "quil").map((g) => g.value)).toEqual([
      "Filter and display",
      "Matching cases",
      "Search",
    ]);
  });
});

describe("what rankGroups drops", () => {
  const labels = (groups: { items: readonly { label: string }[] }[]) =>
    groups.flatMap((g) => g.items.map((i) => i.label));

  it("drops an item matched only by a few scattered letters (A-12)", () => {
    const go = {
      value: "Go to",
      items: [{ label: "Decide on Finance" }, { label: "Add a file to Legal documents" }],
    };
    expect(labels(rankGroups([go], "dec"))).toEqual(["Decide on Finance"]);
  });

  it("matches a label and a keyword each alone, never scattered letters spanning the two (A-12)", () => {
    const go = { value: "Go to", items: [{ label: "Budget", keywords: ["finance"] }] };
    expect(rankGroups([go], "getfin")).toEqual([]);
    expect(labels(rankGroups([go], "fin"))).toEqual(["Budget"]);
    expect(labels(rankGroups([go], "budget fin"))).toEqual(["Budget"]);
  });

  it("finds an item by words, in order, that each start a word of its label or a keyword, spanning the two", () => {
    // The palette's New <process> items, one per Project, as command-palette.tsx builds them.
    const begin = ["new", "start", "create", "case"];
    const catalog = { label: "New Purchase request", keywords: [...begin, "Catalog 7f3a"] };
    const purchasing = { label: "New Purchase request", keywords: [...begin, "Purchasing"] };
    const start = { value: "Start", items: [catalog, purchasing] };
    expect(rankGroups([start], "Purchase request Catalog 7f3a").map((g) => g.items)).toEqual([
      [catalog],
    ]);
    expect(rankGroups([start], "purchase req cat").map((g) => g.items)).toEqual([[catalog]]);
    // Reversed, these words hold no letters of the joined text in order, so nothing is found.
    expect(rankGroups([start], "Catalog purchase request")).toEqual([]);
  });

  it("ranks words in another order low, by letters scattered across the label and keywords", () => {
    const begin = ["new", "start", "create", "case"];
    const catalog = { label: "New Purchase request", keywords: [...begin, "Catalog 7f3a"] };
    const newCase = { label: "New case", keywords: ["new", "start", "create"] };
    // "case new" finds New case by its words in order, and New Purchase request only by "c" and
    // "a" inside "purchase", ranked below it.
    expect(labels(rankGroups([{ value: "Start", items: [catalog, newCase] }], "case new"))).toEqual(
      ["New case", "New Purchase request"],
    );
  });

  it("finds a strict item by words, in order, spanning its label and a keyword", () => {
    const filters = {
      value: "Filter and display",
      items: [{ label: "Status: Overdue", keywords: ["filter"], strict: true }],
    };
    expect(labels(rankGroups([filters], "overdue filter"))).toEqual(["Status: Overdue"]);
  });

  it('lists every "New <process>" under "start case", and not New case', () => {
    const begin = ["new", "start", "create", "case"];
    const start = {
      value: "Start",
      items: [
        { label: "New case", keywords: ["new", "start", "create"] },
        { label: "New Purchase request", keywords: [...begin, "Purchasing"] },
        { label: "New Travel request", keywords: [...begin, "Purchasing"] },
      ],
    };
    expect(labels(rankGroups([start], "start case")).sort()).toEqual([
      "New Purchase request",
      "New Travel request",
    ]);
  });

  it("breaks a tie on the label's own score, so the action named by the word typed leads (A-12)", () => {
    // The settings' Members and its Invite people, as lib/settings-sections.ts words them: each
    // holds "invite" as a keyword, typed whole, and only Invite people's label matches it.
    const go = {
      value: "Go to",
      items: [
        { label: "Members", keywords: ["people", "invite", "roles", "grant", "remove"] },
        { label: "Invite people", keywords: ["invite", "member", "people", "add", "email"] },
      ],
    };
    expect(labels(rankGroups([go], "invite"))).toEqual(["Invite people", "Members"]);
  });

  it("breaks a tie between groups on their best item's label score, as within a group (A-12)", () => {
    const people = {
      value: "People",
      items: [{ label: "Members", keywords: ["people", "invite", "roles"] }],
    };
    const actions = {
      value: "Actions",
      items: [{ label: "Invite people", keywords: ["invite", "member", "add"] }],
    };
    expect(rankGroups([people, actions], "invite").map((g) => g.value)).toEqual([
      "Actions",
      "People",
    ]);
  });

  it("ranks a keyword typed whole above a label that holds the word inside it (guard)", () => {
    const create = {
      value: "Create",
      items: [{ label: "New case", keywords: ["new", "start", "create"] }],
    };
    const order = { value: "Order", items: [{ label: "Order: Started, newest first" }] };
    expect(labels(rankGroups([order, create], "start"))).toEqual([
      "New case",
      "Order: Started, newest first",
    ]);
  });

  // Guards: these pass before the threshold too, and fail if it lands without its rescues.
  it("keeps an abbreviation inside one word, ranked below a direct match (guard)", () => {
    const go = {
      value: "Go to",
      items: [{ label: "Snooze" }, { label: "Approve" }, { label: "April review" }],
    };
    expect(labels(rankGroups([go], "apr"))).toEqual(["April review", "Approve"]);
    expect(labels(rankGroups([go], "snz"))).toEqual(["Snooze"]);
  });

  it("ranks a keyword's match below the same match in a label (guard)", () => {
    const go = {
      value: "Go to",
      items: [
        { label: "Archive", keywords: ["finance"] },
        { label: "Finance", keywords: ["archive"] },
      ],
    };
    expect(labels(rankGroups([go], "fin"))).toEqual(["Finance", "Archive"]);
  });
});

describe("startsWords", () => {
  it("is every typed word starting a word of the label or keywords, however written", () => {
    expect(startsWords({ label: "Courier account" }, "cour")).toBe(true);
    expect(startsWords({ label: "Case 15", keywords: ["Courier account"] }, "ACC cou")).toBe(true);
    expect(startsWords({ label: "From: Jonah Whitlock" }, "courier")).toBe(false);
    expect(startsWords({ label: "Order: Newest" }, "newest order")).toBe(true);
    expect(startsWords({ label: "Anything" }, "  ")).toBe(false);
  });
});

describe("a strict item", () => {
  it("matches by letters inside one word too, ranked below a match by words' starts", () => {
    const filters = {
      value: "Filter and display",
      items: [
        { label: "Status: Snoozed", strict: true },
        { label: "From: Jonah Whitlock", strict: true },
      ],
    };
    const go = { value: "Go to", items: [{ label: "Snapshots" }] };
    expect(rankGroups([filters], "snz")[0]?.items.map((i) => i.label)).toEqual(["Status: Snoozed"]);
    expect(rankGroups([filters], "courier")).toEqual([]);
    expect(rankGroups([filters, go], "sn").map((g) => g.value)).toEqual([
      "Go to",
      "Filter and display",
    ]);
  });
});
