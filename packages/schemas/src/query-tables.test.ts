import { describe, expect, it } from "vitest";
import { contextShapes } from "./context.ts";
import {
  attributeTypeNames,
  authorities,
  caseStates,
  channels,
  identificationMethods,
  outcomeEffects,
  requirementKinds,
  requirementStatuses,
} from "./lists.ts";
import {
  allOf,
  attributeKind,
  attributeRef,
  builtInField,
  builtInFields,
  conditionsOf,
  dayIn,
  dayStart,
  evidenceStates,
  fieldKinds,
  isRelative,
  operatorsOf,
  operatorWords,
  type QueryField,
  type QueryFilter,
  queryOperators,
  querySubjects,
  resolveRelative,
  splitFlat,
  timelinessValues,
} from "./query.ts";
import { conditionWords, filterRefusal, type QueryScope } from "./query-check.ts";
import { boundsOf, type MatchContext, matches } from "./query-match.ts";

/** The case query's closed tables, pinned whole, and the evaluation's every kind and operator. */

describe("the tables", () => {
  it("words every operator in Linear's words, whatever the field holds", () => {
    expect(Object.fromEntries(queryOperators.map((op) => [op, operatorWords(op)]))).toEqual({
      contains: "contains",
      not_contains: "does not contain",
      is: "is",
      is_not: "is not",
      less_than: "less than",
      more_than: "more than",
      before: "before",
      after: "after",
      between: "between",
      any_of: "is any of",
      none_of: "is none of",
      includes_all: "includes all of",
      is_empty: "is empty",
      is_not_empty: "is not empty",
      matches: "matches",
    });
  });

  it("closes each kind's operators", () => {
    const of = (kind: QueryField["kind"], many = false) => [...operatorsOf({ kind, many })];
    expect(Object.fromEntries(fieldKinds.map((k) => [k, of(k)]))).toEqual({
      text: ["contains", "not_contains", "is_empty", "is_not_empty"],
      number: ["is", "is_not", "less_than", "more_than", "between", "is_empty", "is_not_empty"],
      date: ["is", "is_not", "before", "after", "between", "is_empty", "is_not_empty"],
      instant: ["before", "after", "between", "is_empty", "is_not_empty"],
      choice: ["any_of", "none_of", "is_empty", "is_not_empty"],
      person: ["any_of", "none_of", "is_empty", "is_not_empty"],
      reference: ["any_of", "none_of", "is_empty", "is_not_empty"],
      yes_no: ["is", "is_empty", "is_not_empty"],
      case: ["matches"],
    });
    expect(of("person", true)).toEqual([
      "any_of",
      "none_of",
      "includes_all",
      "is_empty",
      "is_not_empty",
    ]);
    expect(operatorsOf({ kind: "text", many: false, operators: ["contains"] })).toEqual([
      "contains",
    ]);
  });

  it("gives each Attribute type its kind, one value or several", () => {
    expect(Object.fromEntries(attributeTypeNames.map((t) => [t, attributeKind(t, false)]))).toEqual(
      {
        text: { kind: "text", many: false },
        email: { kind: "text", many: false },
        phone: { kind: "text", many: false },
        number: { kind: "number", many: false },
        rating: { kind: "number", many: false },
        currency: { kind: "number", many: false },
        date: { kind: "date", many: false },
        timestamp: { kind: "instant", many: false },
        checkbox: { kind: "yes_no", many: false },
        select: { kind: "choice", many: false },
        multi_select: { kind: "choice", many: true },
        location: null,
        record_reference: { kind: "reference", many: false },
        actor_reference: { kind: "person", many: false },
      },
    );
    expect(attributeKind("record_reference", true)).toEqual({ kind: "reference", many: true });
    expect(attributeKind("checkbox", true)).toEqual({ kind: "yes_no", many: false });
    expect(attributeKind("select", true)).toEqual({ kind: "choice", many: false });
    expect(attributeKind("text", true)).toEqual({ kind: "text", many: true });
  });

  it("names each subject's built-in fields, what each holds, and those known only now", () => {
    const shape = (f: QueryField) =>
      `${f.key}:${f.name}:${f.kind}${f.many ? "*" : ""}${f.operators ? `[${f.operators.join(",")}]` : ""}${f.now_only ? "!" : ""}${f.values ? "{values}" : ""}`;
    expect(Object.fromEntries(querySubjects.map((s) => [s, builtInFields[s].map(shape)]))).toEqual({
      cases: [
        "process:Process:choice",
        "process_version:Process version:choice",
        "state:State:choice{values}",
        "stage:Stage:choice*",
        "open_requirement:Open step:choice*",
        "milestone:Milestone:choice*",
        "waiting_on:Waiting on:person*",
        "overdue:Overdue:yes_no[is]",
        "delivery_failed:Delivery failed:yes_no[is]!",
        "no_one_able:No one can act:yes_no[is]",
        "started_by:Started by:person",
        "following:Following:yes_no[is]!",
        "record:Record:reference",
        "party:Party:reference*[any_of,none_of,includes_all]",
        "context:Connected:choice*{values}",
        "context_from:Connected from:reference*[any_of,none_of,includes_all]",
        "number:Case number:number[is,is_not,less_than,more_than,between]",
        "title:Title:text[contains,not_contains]",
        "started:Started:instant[before,after,between]",
        "finished:Ended:instant",
        "updated:Last change:instant[before,after,between]",
      ],
      requirements: [
        "requirement:Step:choice",
        "requirement_kind:Kind:choice{values}",
        "status:Status:choice{values}",
        "process:Process:choice",
        "opened:Opened:instant",
        "due:Due:instant",
        "closed:Closed:instant",
        "timeliness:On time or late:choice{values}",
        "waiting_on:Waiting on:person*",
        "case:Case:case",
      ],
      decisions: [
        "outcome:Outcome:choice",
        "effect:Effect:choice{values}",
        "requirement:Step:choice",
        "process:Process:choice",
        "decided_by:Decided by:person",
        "on_behalf_of:On behalf of:person",
        "decided:Decided:instant[before,after,between]",
        "how_identified:How identified:choice{values}",
        "channel:Channel:choice{values}",
        "authority:Authority:choice{values}",
        "evidence:Evidence:choice{values}",
        "policy_version:Policy version:choice*[any_of,none_of,includes_all]",
        "case:Case:case",
      ],
      records: [
        "title:Name:text[contains,not_contains]",
        "created:Created:instant[before,after,between]",
      ],
    });
    // Each choice field's values are the list it is built from, which its owner pins.
    expect([
      builtInField("cases", "state")?.values,
      builtInField("cases", "context")?.values,
      builtInField("requirements", "timeliness")?.values,
      builtInField("decisions", "how_identified")?.values,
      builtInField("decisions", "channel")?.values,
      builtInField("decisions", "evidence")?.values,
      builtInField("requirements", "requirement_kind")?.values,
      builtInField("requirements", "status")?.values,
      builtInField("decisions", "effect")?.values,
      builtInField("decisions", "authority")?.values,
    ]).toEqual([
      caseStates,
      contextShapes,
      timelinessValues,
      identificationMethods,
      channels,
      evidenceStates,
      requirementKinds,
      requirementStatuses,
      outcomeEffects,
      authorities,
    ]);
    expect(builtInField("records", "process")).toBeUndefined();
    expect([attributeRef("attribute:x"), attributeRef("state")]).toEqual(["x", null]);
  });

  it("reads relative times by day, week, and month, either way, and nothing else", () => {
    const at = new Date("2026-01-31T10:00:00Z");
    expect(["-P2D", "+P1W", "P1M", "-P12M", "P30", "-PD", "P1Y", "1D"].map(isRelative)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(resolveRelative("+P1W", at)).toBe("2026-02-07");
    expect(resolveRelative("-P12M", at)).toBe("2025-01-31");
    expect(resolveRelative("P3D", at)).toBe("2026-02-03");
    expect(resolveRelative("P0D", at)).toBe("2026-01-31");
    expect(resolveRelative("today", at)).toBeNull();
    expect(boundsOf("date", "-P1D", at)).toEqual({
      from: "2026-01-30",
      until: "2026-01-30",
      day: false,
    });
    expect(boundsOf("instant", "-P1D", at)).toEqual({
      from: "2026-01-30T00:00:00.000Z",
      until: "2026-01-31T00:00:00.000Z",
      day: true,
    });
    expect(boundsOf("number", 5, at)).toEqual({ from: 5, until: 5, day: false });
  });

  it("counts a relative day in the Organization calendar's zone, its midnight there, across a clock change", () => {
    // 01:30 UTC on 1 November is still 31 October in New York.
    const at = new Date("2026-11-01T01:30:00Z");
    expect(resolveRelative("P0D", at, "America/New_York")).toBe("2026-10-31");
    expect(resolveRelative("P0D", at, "UTC")).toBe("2026-11-01");
    expect(dayIn(at, "Asia/Kolkata")).toBe("2026-11-01");
    // New York leaves daylight time on 1 November: that day begins at 04:00 UTC, the next at 05:00.
    expect(boundsOf("instant", "P1D", at, "America/New_York")).toEqual({
      from: "2026-11-01T04:00:00.000Z",
      until: "2026-11-02T05:00:00.000Z",
      day: true,
    });
    expect(dayStart("2026-03-08", "America/New_York").toISOString()).toBe(
      "2026-03-08T05:00:00.000Z",
    );
    expect(dayStart("2026-03-09", "America/New_York").toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    );
    expect(dayStart("2026-10-15", "Not/A_Zone").toISOString()).toBe("2026-10-15T00:00:00.000Z");
    expect(dayStart("2026-10-15", "Asia/Kolkata").toISOString()).toBe("2026-10-14T18:30:00.000Z");
  });

  it("matches an instant against a relative day whole: after it begins the next day, between ends with the last", () => {
    const zoned: MatchContext = {
      ...ctx,
      at: new Date("2026-10-15T12:00:00Z"),
      timeZone: "America/New_York",
    };
    const row = (iso: string) => ({ at: [iso] });
    const started = (op: "before" | "after", value: string) => ({ field: "at", op, value });
    // 14 October in New York runs from 04:00 UTC on the 14th to 04:00 UTC on the 15th.
    expect(matches(started("after", "-P1D"), row("2026-10-15T03:59:59Z"), zoned)).toBe(false);
    expect(matches(started("after", "-P1D"), row("2026-10-15T04:00:00Z"), zoned)).toBe(true);
    expect(matches(started("before", "-P1D"), row("2026-10-14T03:59:59Z"), zoned)).toBe(true);
    expect(matches(started("before", "-P1D"), row("2026-10-14T04:00:00Z"), zoned)).toBe(false);
    const lastWeek = { field: "at", op: "between" as const, value: ["-P1W", "P0D"] };
    expect(matches(lastWeek, row("2026-10-16T03:59:00Z"), zoned)).toBe(true);
    expect(matches(lastWeek, row("2026-10-16T04:00:00Z"), zoned)).toBe(false);
    expect(matches(lastWeek, row("2026-10-08T04:00:00Z"), zoned)).toBe(true);
    expect(matches(lastWeek, row("2026-10-08T03:59:00Z"), zoned)).toBe(false);
  });

  it("flattens AND, keeps one filter whole, and lists every condition, nested NOT and OR too", () => {
    const a: QueryFilter = { field: "overdue", op: "is", value: true };
    const b: QueryFilter = { field: "title", op: "contains", value: "x" };
    expect(allOf(a)).toBe(a);
    expect(allOf(undefined, a, { and: [b] })).toEqual({ and: [a, b] });
    expect(allOf()).toEqual({ and: [] });
    expect(conditionsOf({ or: [a, { not: b }] })).toEqual([a, b]);
    expect(splitFlat(undefined)).toEqual({ flat: {}, rest: undefined });
    expect(splitFlat({ not: b })).toEqual({ flat: {}, rest: { not: b } });
    expect(splitFlat({ field: "waiting_on", op: "any_of", value: ["me", "you"] }).flat).toEqual({});
    expect(splitFlat({ field: "overdue", op: "is", value: true })).toEqual({
      flat: { overdue: true },
      rest: undefined,
    });
  });
});

const fields: QueryField[] = [
  { key: "at", name: "At", kind: "instant", many: false },
  { key: "day", name: "Day", kind: "date", many: false },
  { key: "who", name: "Who", kind: "person", many: true },
  { key: "ref", name: "Ref", kind: "reference", many: false },
  { key: "ok", name: "Ok", kind: "yes_no", many: false },
  { key: "n", name: "N", kind: "number", many: true },
  { key: "t", name: "T", kind: "text", many: false },
  { key: "case", name: "Case", kind: "case", many: false },
  { key: "state", name: "State", kind: "choice", many: false },
];
const fieldOf = (_s: unknown, key: string) => fields.find((f) => f.key === key);
const ctx: MatchContext = {
  subject: "decisions",
  fieldOf,
  me: "me-id",
  at: new Date("2026-10-15T12:00:00Z"),
};
const m = (f: QueryFilter, row: Record<string, unknown>) => matches(f, row as never, ctx);

describe("the evaluation, kind by kind", () => {
  const row = {
    at: ["2026-10-10T00:00:00Z"],
    day: ["2026-10-14"],
    who: ["me-id", "other"],
    ref: ["r1"],
    ok: [false],
    n: [3, 9],
    t: ["Acme Ltd"],
    case: { state: ["active"] },
  };
  it.each<[QueryFilter, boolean]>([
    [{ field: "at", op: "before", value: "2026-10-11T00:00:00Z" }, true],
    [{ field: "at", op: "after", value: "2026-10-11T00:00:00Z" }, false],
    [{ field: "at", op: "after", value: "-P3D" }, false],
    [{ field: "at", op: "after", value: "-P7D" }, true],
    [{ field: "at", op: "after", value: "-P30D" }, true],
    [{ field: "at", op: "between", value: ["2026-10-09T00:00:00Z", "2026-10-10T00:00:00Z"] }, true],
    [
      { field: "at", op: "between", value: ["2026-10-10T00:00:01Z", "2026-10-11T00:00:00Z"] },
      false,
    ],
    [{ field: "day", op: "is", value: "-P1D" }, true],
    [{ field: "day", op: "before", value: "2026-10-14" }, false],
    [{ field: "day", op: "after", value: "2026-10-13" }, true],
    [{ field: "who", op: "any_of", value: ["me"] }, true],
    [{ field: "who", op: "includes_all", value: ["me", "other"] }, true],
    [{ field: "who", op: "includes_all", value: ["me", "third"] }, false],
    [{ field: "who", op: "none_of", value: ["third"] }, true],
    [{ field: "ref", op: "any_of", value: ["me"] }, false],
    [{ field: "ok", op: "is", value: false }, true],
    [{ field: "ok", op: "is", value: true }, false],
    [{ field: "n", op: "is", value: 9 }, true],
    [{ field: "n", op: "less_than", value: 3 }, false],
    [{ field: "n", op: "more_than", value: 8 }, true],
    [{ field: "n", op: "between", value: [4, 8] }, false],
    [{ field: "t", op: "contains", value: "acme" }, true],
    [{ field: "t", op: "not_contains", value: "LTD" }, false],
    [{ field: "t", op: "is_empty" }, false],
    [{ field: "t", op: "is_not_empty" }, true],
    [
      { field: "case", op: "matches", value: { field: "state", op: "any_of", value: ["active"] } },
      true,
    ],
    [
      { field: "case", op: "matches", value: { field: "state", op: "any_of", value: ["closed"] } },
      false,
    ],
    [{ field: "nowhere", op: "is_empty" }, false],
  ])("%j is %s", (filter, expected) => {
    expect(m(filter, row)).toBe(expected);
  });

  it("reads a missing value as none, and a missing Case as one with none", () => {
    expect(m({ field: "t", op: "is_empty" }, {})).toBe(true);
    expect(m({ field: "case", op: "matches", value: { field: "state", op: "is_empty" } }, {})).toBe(
      true,
    );
    expect(
      m(
        { field: "case", op: "matches", value: { field: "state", op: "is_empty" } },
        { case: ["x"] },
      ),
    ).toBe(true);
  });
});

describe("refusals and words, kind by kind", () => {
  const scope: QueryScope = { subject: "cases", fieldOf: (_s, k) => fieldOf(_s, k), asOf: false };
  const say = (f: QueryFilter) => filterRefusal(f, scope)?.message ?? null;
  it.each<[QueryFilter, string | null]>([
    [{ field: "at", op: "before", value: "2026-10-10T09:00:00Z" }, null],
    [
      { field: "at", op: "before", value: "2026-10-10" },
      "At before needs a time, such as 2026-10-15T09:00:00Z, or one before or after the query's, such as -P30D.",
    ],
    [
      { field: "at", op: "before", value: "2026-10-10T09:00+02:00" },
      "At before needs a time, such as 2026-10-15T09:00:00Z, or one before or after the query's, such as -P30D.",
    ],
    [
      { field: "at", op: "before", value: "2026-13-10T09:00:00Z" },
      "At before needs a time, such as 2026-10-15T09:00:00Z, or one before or after the query's, such as -P30D.",
    ],
    [
      { field: "day", op: "is", value: "2026-02-31" },
      "Day is needs a date, such as 2026-10-15, or a time before or after the query's, such as -P30D.",
    ],
    [{ field: "day", op: "is", value: "-P2W" }, null],
    [{ field: "n", op: "between", value: [1, 2] }, null],
    [{ field: "n", op: "between", value: [1, "2"] }, "N between needs two values, each a number."],
    [{ field: "n", op: "is", value: Number.NaN }, "N is needs a number."],
    [{ field: "who", op: "any_of", value: ["me"] }, null],
    [{ field: "who", op: "any_of", value: [] }, "Who is any of needs a list of 1 to 100 values."],
    [{ field: "who", op: "any_of", value: "me" }, "Who is any of needs a list of 1 to 100 values."],
    [
      { field: "ref", op: "any_of", value: ["me"] },
      "Ref is any of needs each value to be a record's id.",
    ],
    [{ field: "ref", op: "any_of", value: ["0190a000-0000-7000-8000-0000000000aa"] }, null],
    [
      { field: "state", op: "any_of", value: [""] },
      "State is any of needs each value to be a value.",
    ],
    [{ field: "t", op: "contains", value: "" }, "T contains needs text of at most 200 characters."],
    [
      { field: "t", op: "contains", value: "x".repeat(201) },
      "T contains needs text of at most 200 characters.",
    ],
    [{ field: "case", op: "matches", value: ["x"] }, "Case matches needs a case filter."],
    [{ field: "ok", op: "is", value: true }, null],
  ])("%j", (filter, sentence) => {
    expect(say(filter)).toBe(sentence);
  });

  it("refuses a slug several Attributes share", () => {
    expect(
      filterRefusal(
        { field: "attribute:vendor", op: "is_empty" },
        { ...scope, fieldOf: () => "ambiguous" },
      )?.message,
    ).toBe("Several attributes are called vendor; name one by its id.");
  });

  it("says each kind of value as a chip does", () => {
    const words = (f: QueryFilter, label?: (v: string) => string) =>
      conditionWords(
        f as never,
        fieldOf(null, (f as { field: string }).field) as QueryField,
        label,
      );
    expect(words({ field: "ok", op: "is", value: false }).value).toBe("no");
    expect(words({ field: "ok", op: "is", value: true }).value).toBe("yes");
    expect(words({ field: "n", op: "between", value: [1000, 25000] }).value).toBe(
      "1,000 and 25,000",
    );
    expect(
      words({ field: "who", op: "includes_all", value: ["me", "x", "y"] }, (v) => v.toUpperCase())
        .value,
    ).toBe("me, X, and Y");
    expect(words({ field: "at", op: "before", value: "P1W" }).value).toBe("in 1 week");
    expect(words({ field: "at", op: "before", value: "-P2M" }).value).toBe("2 months ago");
    expect(words({ field: "t", op: "contains", value: "Acme" }).value).toBe("Acme");
    expect(words({ field: "t", op: "is_empty" })).toEqual({
      field: "T",
      op: "is empty",
      value: "",
    });
    expect(words({ field: "case", op: "matches", value: { and: [] } }).value).toBe("a case filter");
  });
});
