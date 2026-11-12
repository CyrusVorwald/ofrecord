import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { filterFor, QueryFilter } from "./case-query.ts";
import {
  allOf,
  attributeKind,
  builtInField,
  builtInFields,
  dayIn,
  dayStart,
  type QueryFilter as Filter,
  operatorsOf,
  type QueryField,
  resolveRelative,
  shortcutConditions,
  splitFlat,
} from "./query.ts";
import { conditionWords, filterRefusal, type QueryScope } from "./query-check.ts";
import { type MatchContext, matches, type QueryRow } from "./query-match.ts";

const amount: QueryField = { key: "attribute:amount", name: "Amount", kind: "number", many: false };
const vendor: QueryField = { key: "attribute:vendor", name: "Vendor", kind: "text", many: false };
const tags: QueryField = { key: "attribute:tags", name: "Tags", kind: "choice", many: true };
const due: QueryField = { key: "attribute:due", name: "Due", kind: "date", many: false };
const urgent: QueryField = { key: "attribute:urgent", name: "Urgent", kind: "yes_no", many: false };
const attributes = [amount, vendor, tags, due, urgent];

const fieldOf: MatchContext["fieldOf"] = (subject, key) =>
  attributes.find((f) => f.key === key) ?? builtInField(subject, key);
const scope: QueryScope = { subject: "cases", fieldOf, asOf: false };
const refusal = (filter: Filter, asOf = false) =>
  filterRefusal(filter, { ...scope, asOf })?.message;

// A requirement's status and kind, and a decision's effect and authority, are closed lists (schemas B-6).
describe("the closed fields of requirements and decisions", () => {
  it.each<[QueryScope["subject"], Filter, string]>([
    [
      "requirements",
      { field: "status", op: "any_of", value: ["pending"] },
      "Status has no value pending.",
    ],
    [
      "requirements",
      { field: "requirement_kind", op: "any_of", value: ["vote"] },
      "Kind has no value vote.",
    ],
    [
      "decisions",
      { field: "effect", op: "any_of", value: ["approves"] },
      "Effect has no value approves.",
    ],
    [
      "decisions",
      { field: "authority", op: "any_of", value: ["boss"] },
      "Authority has no value boss.",
    ],
  ])("%s refuses %j", (subject, filter, message) => {
    expect(filterRefusal(filter, { ...scope, subject })?.message).toBe(message);
  });
});

describe("the case query refuses an illegal filter with a sentence", () => {
  it.each<[Filter, string]>([
    [
      { field: "attribute:amount", op: "contains", value: "10" },
      "Amount cannot use contains; choose is, is not, less than, more than, between, is empty, or is not empty.",
    ],
    [
      { field: "attribute:amount", op: "more_than", value: "ten" },
      "Amount more than needs a number.",
    ],
    [{ field: "attribute:vendor", op: "is_empty", value: "x" }, "Vendor is empty takes no value."],
    [{ field: "attribute:vendor", op: "contains" }, "Vendor contains needs a value."],
    [{ field: "budget", op: "is", value: 1 }, "No field is called budget."],
    [{ field: "state", op: "any_of", value: ["pending"] }, "State has no value pending."],
    [
      { field: "waiting_on", op: "any_of", value: ["sam"] },
      "Waiting on is any of needs each value to be a person's id, me, role:<name>, or actor:<id>.",
    ],
    // A Role's pool and a person named are Waiting on's alone (RL-4).
    [
      { field: "waiting_on", op: "any_of", value: ["role:"] },
      "Waiting on is any of needs each value to be a person's id, me, role:<name>, or actor:<id>.",
    ],
    [
      { field: "started_by", op: "any_of", value: ["role:Finance"] },
      "Started by is any of needs each value to be a person's id or me.",
    ],
    [
      { field: "attribute:due", op: "between", value: ["2026-01-01"] },
      "Due between needs two values, each a date, such as 2026-10-15, or a time before or after the query's, such as -P30D.",
    ],
    [{ field: "overdue", op: "is", value: "yes" }, "Overdue is needs yes or no."],
    [
      { field: "case", op: "matches", value: { field: "state", op: "any_of", value: ["active"] } },
      "No field is called case.",
    ],
  ])("%j", (filter, sentence) => {
    expect(refusal(filter)).toBe(sentence);
  });

  it("refuses a field known only now when the query reads an earlier time", () => {
    const filter: Filter = { field: "delivery_failed", op: "is", value: true };
    expect(refusal(filter)).toBeUndefined();
    expect(refusal(filter, true)).toBe(
      "Delivery failed is known only now; clear the as of time or this filter.",
    );
  });

  it("names the path of the condition it refuses, and refuses a tree too deep or too large", () => {
    const filter: Filter = {
      and: [
        { field: "overdue", op: "is", value: true },
        { or: [{ field: "x", op: "is", value: 1 }] },
      ],
    };
    expect(filterRefusal(filter, scope)?.path).toEqual(["and", 1, "or", 0]);
    const deep: Filter = {
      not: { not: { not: { not: { field: "overdue", op: "is", value: true } } } },
    };
    expect(refusal(deep)).toBe("A filter nests at most 4 levels.");
    const many: Filter = {
      or: Array.from({ length: 51 }, () => ({ field: "overdue", op: "is", value: true })),
    };
    expect(refusal(many)).toBe("A filter holds at most 50 conditions.");
  });

  // Postgres refuses each of these as a timestamptz, so the check must, with its own sentence.
  it("refuses an instant Postgres cannot hold: a day that does not exist, year 0, an offset past 15:59", () => {
    const started = (value: string): Filter => ({ field: "started", op: "before", value });
    for (const value of [
      "2026-02-31T00:00:00Z",
      "0000-01-01T00:00:00Z",
      "2026-01-01T00:00:00+23:00",
      "2026-01-01T00:00:00+16:00",
    ])
      expect(refusal(started(value)), value).toMatch(/^Started before needs a time/);
    for (const value of [
      "2028-02-29T00:00:00Z",
      "2026-01-01T00:00:00+15:59",
      "0001-01-01T00:00:00Z",
    ])
      expect(refusal(started(value)), value).toBeUndefined();
    expect(refusal({ field: "attribute:due", op: "before", value: "0000-01-01" })).toMatch(
      /^Due before needs a date/,
    );
  });

  it("refuses a reference that holds an id with text around it", () => {
    const id = "0192f0a0-0000-7000-8000-000000000001";
    const record = (value: string): Filter => ({ field: "record", op: "any_of", value: [value] });
    expect(refusal(record(id))).toBeUndefined();
    expect(refusal(record(id.toUpperCase()))).toBeUndefined();
    expect(refusal(record(`x${id}`))).toMatch(/needs/);
    expect(refusal(record(`${id}x`))).toMatch(/needs/);
  });

  // Each limit holds at itself and refuses one past it (QUERY_LIMITS).
  it("holds a tree at each of its limits and refuses one past it", () => {
    const tags = (n: number): Filter => ({
      field: "attribute:tags",
      op: "any_of",
      value: Array.from({ length: n }, (_, i) => `t${i}`),
    });
    expect(refusal(tags(100))).toBeUndefined();
    expect(refusal(tags(101))).toMatch(/100/);
    const vendor = (n: number): Filter => ({
      field: "attribute:vendor",
      op: "contains",
      value: "v".repeat(n),
    });
    expect(refusal(vendor(200))).toBeUndefined();
    expect(refusal(vendor(201))).toMatch(/200/);
    const overdue: Filter = { field: "overdue", op: "is", value: true };
    expect(refusal({ not: { not: { not: overdue } } })).toBeUndefined();
    expect(refusal({ or: Array.from({ length: 50 }, () => overdue) })).toBeUndefined();
  });

  it("checks a Requirement's case filter as a case filter", () => {
    const filter: Filter = {
      field: "case",
      op: "matches",
      value: { field: "overdue", op: "is", value: 3 },
    };
    expect(filterRefusal(filter, { ...scope, subject: "decisions" })).toEqual({
      path: ["value"],
      message: "Overdue is needs yes or no.",
    });
  });
});

describe("the zod form", () => {
  const cases = filterFor("cases");
  it("reads a tree as JSON or as the JSON text a query string carries", () => {
    const tree = { and: [{ field: "state", op: "any_of", value: ["active"] }] };
    expect(cases.parse(tree)).toEqual(tree);
    expect(cases.parse(JSON.stringify(tree))).toEqual(tree);
    expect(cases.safeParse("{").error?.issues[0]?.message).toBe("Send the filter as JSON.");
  });

  it("refuses a built-in field's illegal operator and leaves an Attribute's to the service", () => {
    expect(cases.safeParse({ field: "title", op: "is_empty" }).error?.issues[0]?.message).toBe(
      "Title cannot use is empty; choose contains or does not contain.",
    );
    expect(cases.safeParse({ field: "attribute:amount", op: "contains", value: "1" }).success).toBe(
      true,
    );
    expect(QueryFilter.safeParse({ field: "x", op: "nope" }).success).toBe(false);
    expect(QueryFilter.safeParse({ and: [], extra: 1 }).success).toBe(false);
  });
});

describe("list-cases's flat filters are conditions of the tree", () => {
  it("names each as the tree's condition, in list-cases's order", () => {
    expect(
      shortcutConditions({
        final_state: "active",
        assignee_actor_id: "me",
        started_from: new Date("2026-05-01T00:00:00Z"),
        started_until: "2026-06-01T00:00:00Z",
        overdue: false,
      }),
    ).toEqual([
      { field: "state", op: "any_of", value: ["active"] },
      { field: "waiting_on", op: "any_of", value: ["me"] },
      { field: "overdue", op: "is", value: false },
      { not: { field: "started", op: "before", value: "2026-05-01T00:00:00.000Z" } },
      { field: "started", op: "before", value: "2026-06-01T00:00:00Z" },
    ]);
  });
});

describe("an address carries the tree as flat filters and the rest", () => {
  it("reads back every flat filter it splits off, keeping what has no flat name", async () => {
    const rest = { field: "attribute:amount", op: "more_than", value: 5 } as const;
    await fc.assert(
      fc.property(
        fc.record(
          {
            final_state: fc.constantFrom("active", "closed"),
            assignee_actor_id: fc.constantFrom("me", "0190f0f0-0000-7000-8000-000000000001"),
            waiting_on_role: fc.constantFrom("Finance", "Grants manager"),
            overdue: fc.boolean(),
            stage_id: fc.constantFrom("review", "approval"),
            started_from: fc.constant("2026-05-01T00:00:00.000Z"),
            started_until: fc.constant("2026-06-01T00:00:00.000Z"),
          },
          { requiredKeys: [] },
        ),
        fc.boolean(),
        (flat, withRest) => {
          const tree = allOf(...shortcutConditions(flat), ...(withRest ? [rest] : []));
          const split = splitFlat(tree);
          expect(split.flat).toEqual(flat);
          expect(split.rest).toEqual(withRest ? rest : undefined);
        },
      ),
    );
  });

  it("reads a condition back as its flat filter whatever order its keys were written in", () => {
    expect(splitFlat({ op: "is", value: true, field: "overdue" } as Filter).flat).toEqual({
      overdue: true,
    });
    expect(splitFlat({ value: ["p1"], op: "any_of", field: "process" } as Filter).flat).toEqual({
      process_id: "p1",
    });
    expect(splitFlat({ field: "process", op: "any_of", value: "p1" } as Filter).flat).toEqual({});
    // A Role's pool is its own flat filter, never a person's (RL-4).
    expect(
      splitFlat({ field: "waiting_on", op: "any_of", value: ["role:Finance"] } as Filter).flat,
    ).toEqual({ waiting_on_role: "Finance" });
    expect(
      splitFlat({ field: "waiting_on", op: "any_of", value: ["actor:x"] } as Filter).flat,
    ).toEqual({});
  });

  it("leaves a part whose value the flat name refuses in the rest, with keeps", () => {
    const relative: Filter = { field: "started", op: "before", value: "-P30D" };
    const instant: Filter = { field: "started", op: "before", value: "2026-10-05T04:00:00.000Z" };
    const keeps = (_key: string, value: string | boolean) =>
      typeof value !== "string" || !value.startsWith("-P");
    expect(
      splitFlat({ and: [relative, { field: "overdue", op: "is", value: true }] }, keeps),
    ).toEqual({ flat: { overdue: true }, rest: relative });
    expect(splitFlat(instant, keeps)).toEqual({
      flat: { started_until: "2026-10-05T04:00:00.000Z" },
      rest: undefined,
    });
  });

  it("keeps a second condition on one flat name in the rest", () => {
    const tree: Filter = {
      and: [
        { field: "state", op: "any_of", value: ["active"] },
        { field: "state", op: "any_of", value: ["closed"] },
        { field: "state", op: "any_of", value: ["active", "closed"] },
      ],
    };
    expect(splitFlat(tree)).toEqual({
      flat: { final_state: "active" },
      rest: {
        and: [
          { field: "state", op: "any_of", value: ["closed"] },
          { field: "state", op: "any_of", value: ["active", "closed"] },
        ],
      },
    });
  });
});

describe("Attribute types as query fields", () => {
  it("fixes each type's kind and the operators it takes", () => {
    expect(attributeKind("currency", false)).toEqual({ kind: "number", many: false });
    expect(attributeKind("multi_select", true)).toEqual({ kind: "choice", many: true });
    expect(attributeKind("location", false)).toBeNull();
    expect(operatorsOf({ kind: "choice", many: true })).toContain("includes_all");
    expect(operatorsOf({ kind: "choice", many: false })).not.toContain("includes_all");
  });

  it("says a condition as a chip shows it", () => {
    expect(
      conditionWords({ field: "attribute:amount", op: "more_than", value: 10000 }, amount),
    ).toEqual({
      field: "Amount",
      op: "more than",
      value: "10,000",
    });
    expect(
      conditionWords({ field: "attribute:tags", op: "any_of", value: ["a", "b"] }, tags, (v) =>
        v.toUpperCase(),
      ),
    ).toEqual({ field: "Tags", op: "is any of", value: "A or B" });
    // One chosen value is said as Linear says it (owner, 28 October).
    expect([
      conditionWords({ field: "attribute:tags", op: "any_of", value: ["a"] }, tags).op,
      conditionWords({ field: "attribute:tags", op: "none_of", value: ["a"] }, tags).op,
      conditionWords({ field: "attribute:tags", op: "none_of", value: ["a", "b"] }, tags).op,
      conditionWords({ field: "attribute:tags", op: "includes_all", value: ["a"] }, tags).op,
    ]).toEqual(["is", "is not", "is none of", "includes all of"]);
    expect(conditionWords({ field: "attribute:due", op: "after", value: "-P30D" }, due).value).toBe(
      "30 days ago",
    );
  });

  // The words read the grammar the evaluator reads, so they never word a value it refuses.
  it("words a relative value past the grammar's four digits as written, and does not throw", () => {
    const when = { at: new Date("2026-10-15T12:00:00Z"), timeZone: "UTC" };
    const span = { field: "attribute:due", op: "between", value: ["-P12345D", "P0D"] } as const;
    expect(conditionWords(span, due).value).toBe("-P12345D and today");
    expect(conditionWords(span, due, undefined, when).value).toBe("-P12345D and today · 15 Oct");
  });

  it("names a relative date with the days it covers in the Organization's zone", () => {
    const when = { at: new Date("2026-10-15T12:00:00Z"), timeZone: "America/New_York" };
    expect(
      conditionWords(
        { field: "attribute:due", op: "between", value: ["-P4W", "P0D"] },
        due,
        undefined,
        when,
      ),
    ).toEqual({ field: "Due", op: "in the", value: "last 4 weeks · 17 Sept to 15 Oct" });
    expect(
      conditionWords({ field: "attribute:due", op: "between", value: ["-P1D", "P0D"] }, due).value,
    ).toBe("last day");
    expect(
      conditionWords({ field: "attribute:due", op: "after", value: "-P30D" }, due, undefined, when)
        .value,
    ).toBe("30 days ago · 15 Sept");
    // Late on 15 October in New York is already the 16th in UTC.
    const late = { at: new Date("2026-10-16T02:00:00Z"), timeZone: "America/New_York" };
    expect(
      conditionWords({ field: "attribute:due", op: "before", value: "P0D" }, due, undefined, late)
        .value,
    ).toBe("today · 15 Oct");
  });

  // A drilled date bucket's range is two instants, its local midnights (R2-20 re-check, R1).
  it("names an instant by its day in the Organization's zone, and its time where it is not midnight", () => {
    const updated: QueryField = {
      key: "updated",
      name: "Last change",
      kind: "instant",
      many: false,
    };
    const ny = { at: new Date("2026-10-15T12:00:00Z"), timeZone: "America/New_York" };
    const words = (value: string, when?: typeof ny) =>
      conditionWords({ field: "updated", op: "before", value }, updated, undefined, when).value;
    expect(words("2026-10-12T04:00:00.000Z", ny)).toBe("12 Oct");
    expect(words("2026-10-12T00:00:00.000Z", ny)).toBe("11 Oct, 20:00");
    expect(words("2026-10-12T00:00:00.000Z")).toBe("12 Oct");
    expect(
      conditionWords(
        {
          field: "updated",
          op: "between",
          value: ["2026-10-05T04:00:00.000Z", "2026-10-12T04:00:00.000Z"],
        },
        updated,
        undefined,
        ny,
      ).value,
    ).toBe("5 Oct and 12 Oct");
  });

  it("counts a relative value from the query's instant", () => {
    const at = new Date("2026-10-15T12:00:00Z");
    expect(resolveRelative("-P30D", at)).toBe("2026-09-15");
    expect(resolveRelative("P1W", at)).toBe("2026-10-22");
    expect(resolveRelative("-P1M", at)).toBe("2026-09-15");
  });

  // In Santiago, Havana, Cairo and Beirut the spring change skips midnight itself, so a day begins at 01:00,
  // the first instant of the new offset, as the engine's working calendar reads it (wall-time.ts).
  it("begins a day whose midnight a clock change skips at the first instant after the gap", () => {
    expect(dayStart("2026-09-06", "America/Santiago").toISOString()).toBe(
      "2026-09-06T04:00:00.000Z",
    );
    expect(dayStart("2026-03-08", "America/Havana").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(dayStart("2026-04-24", "Africa/Cairo").toISOString()).toBe("2026-04-23T22:00:00.000Z");
    expect(dayStart("2026-03-29", "Asia/Beirut").toISOString()).toBe("2026-03-28T22:00:00.000Z");
    expect(dayIn(dayStart("2026-04-24", "Africa/Cairo"), "Africa/Cairo")).toBe("2026-04-24");
    // A midnight the autumn change repeats begins the day at its first.
    expect(dayStart("2026-11-01", "America/Havana").toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(dayIn(new Date("2026-09-06T03:59:59Z"), "America/Santiago")).toBe("2026-09-05");
    expect(dayIn(new Date("2026-09-06T04:00:00Z"), "America/Santiago")).toBe("2026-09-06");
  });

  // As Postgres's `date - interval '1 month'` and Temporal's constrain do: past the target month's
  // last day, the month's last day.
  it("moves a month to the target month's last day when the day is past it", () => {
    expect(resolveRelative("-P1M", new Date("2026-03-31T12:00:00Z"))).toBe("2026-02-28");
    expect(resolveRelative("P1M", new Date("2026-01-31T12:00:00Z"))).toBe("2026-02-28");
    expect(resolveRelative("-P12M", new Date("2028-02-29T12:00:00Z"))).toBe("2027-02-28");
    expect(resolveRelative("P1M", new Date("2028-01-30T12:00:00Z"))).toBe("2028-02-29");
    expect(resolveRelative("-P2M", new Date("2026-12-31T12:00:00Z"))).toBe("2026-10-31");
  });
});

// Property tests: the laws every compiler of the tree keeps (DECISIONS.md, The case query).
const ctx: MatchContext = {
  subject: "cases",
  fieldOf,
  me: "me-id",
  at: new Date("2026-10-15T00:00:00Z"),
};
const rowArb: fc.Arbitrary<QueryRow> = fc.record({
  "attribute:amount": fc.array(fc.integer({ min: 0, max: 20 }), { maxLength: 2 }),
  "attribute:vendor": fc.array(fc.constantFrom("Acme", "acme ltd", "Bolt"), { maxLength: 2 }),
  "attribute:tags": fc.uniqueArray(fc.constantFrom("a", "b", "c"), { maxLength: 3 }),
  "attribute:due": fc.array(fc.constantFrom("2026-09-01", "2026-10-15", "2026-11-30"), {
    maxLength: 1,
  }),
  "attribute:urgent": fc.array(fc.boolean(), { maxLength: 1 }),
});
const conditionArb: fc.Arbitrary<Filter> = fc.oneof(
  fc
    .record({
      field: fc.constant("attribute:amount"),
      op: fc.constantFrom("is", "is_not", "less_than", "more_than", "is_empty", "is_not_empty"),
      value: fc.integer({ min: 0, max: 20 }),
    })
    .map(
      (c) =>
        (c.op.startsWith("is_") && c.op !== "is_not" ? { field: c.field, op: c.op } : c) as Filter,
    ),
  fc.tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 20 })).map(
    ([a, b]) =>
      ({
        field: "attribute:amount",
        op: "between",
        value: [Math.min(a, b), Math.max(a, b)],
      }) as Filter,
  ),
  fc.record({
    field: fc.constant("attribute:vendor"),
    op: fc.constantFrom("contains", "not_contains"),
    value: fc.constantFrom("acme", "BOLT", "x"),
  }) as fc.Arbitrary<Filter>,
  fc.record({
    field: fc.constant("attribute:tags"),
    op: fc.constantFrom("any_of", "none_of", "includes_all"),
    value: fc.uniqueArray(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 3 }),
  }) as fc.Arbitrary<Filter>,
  fc.record({
    field: fc.constant("attribute:due"),
    op: fc.constantFrom("is", "before", "after"),
    value: fc.constantFrom("2026-10-15", "-P30D", "P30D"),
  }) as fc.Arbitrary<Filter>,
  fc.record({
    field: fc.constant("attribute:urgent"),
    op: fc.constant("is"),
    value: fc.boolean(),
  }) as fc.Arbitrary<Filter>,
);
const treeArb: fc.Arbitrary<Filter> = fc.letrec<{ tree: Filter }>((tie) => ({
  tree: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    conditionArb,
    fc.record({ and: fc.array(tie("tree"), { maxLength: 3 }) }),
    fc.record({ or: fc.array(tie("tree"), { maxLength: 3 }) }),
    fc.record({ not: tie("tree") }),
  ),
})).tree;

describe("laws of the evaluation", () => {
  const m = (f: Filter, row: QueryRow) => matches(f, row, ctx);
  it("every random tree is one the check accepts", async () => {
    await fc.assert(
      fc.property(
        treeArb,
        (f) =>
          filterRefusal(f, scope) === null ||
          /nests|holds/.test(filterRefusal(f, scope)?.message ?? ""),
      ),
    );
  });
  it("NOT negates; a negative operator is NOT its positive, on a row with no value too", async () => {
    await fc.assert(
      fc.property(treeArb, rowArb, (f, row) => {
        expect(m({ not: f }, row)).toBe(!m(f, row));
        if ("op" in f && ["is", "contains", "any_of", "is_empty"].includes(f.op)) {
          const negative = {
            is: "is_not",
            contains: "not_contains",
            any_of: "none_of",
            is_empty: "is_not_empty",
          }[f.op as "is"];
          expect(m({ ...f, op: negative } as Filter, row)).toBe(!m(f, row));
        }
      }),
    );
  });
  // DECISIONS.md, The case query: a condition on a field of several values holds when some value
  // meets it.
  it("holds a positive condition on several values when some value meets it", async () => {
    const positive = conditionArb.filter(
      (f) => "op" in f && ["contains", "less_than", "more_than", "is", "between"].includes(f.op),
    );
    await fc.assert(
      fc.property(positive, rowArb, (f, row) => {
        const field = (f as { field: string }).field;
        const values = (row[field] ?? []) as unknown[];
        expect(m(f, row)).toBe(values.some((v) => m(f, { ...row, [field]: [v] } as QueryRow)));
      }),
    );
  });

  it("compares instants as times, not text, whatever their offsets", () => {
    const at: QueryField = { key: "attribute:at", name: "At", kind: "instant", many: false };
    const local: MatchContext = { ...ctx, fieldOf: (s, k) => (k === at.key ? at : fieldOf(s, k)) };
    // 01:00 at +02:00 is 23:00 the day before in UTC.
    const row = { "attribute:at": ["2026-10-15T01:00:00+02:00"] } as QueryRow;
    expect(
      matches({ field: at.key, op: "before", value: "2026-10-15T00:00:00Z" }, row, local),
    ).toBe(true);
    expect(matches({ field: at.key, op: "after", value: "2026-10-14T22:59:59Z" }, row, local)).toBe(
      true,
    );
  });

  it("De Morgan holds, AND of none holds, OR of none does not", async () => {
    await fc.assert(
      fc.property(treeArb, treeArb, rowArb, (a, b, row) => {
        expect(m({ not: { and: [a, b] } }, row)).toBe(m({ or: [{ not: a }, { not: b }] }, row));
        expect(m({ and: [] }, row)).toBe(true);
        expect(m({ or: [] }, row)).toBe(false);
        expect(m({ and: [a, b] }, row)).toBe(m(a, row) && m(b, row));
      }),
    );
  });
  it("between is the two comparisons it names, inclusive; includes all implies includes any", async () => {
    await fc.assert(
      fc.property(
        rowArb,
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        (row, x, y) => {
          const [lo, hi] = [Math.min(x, y), Math.max(x, y)];
          const values = (row["attribute:amount"] ?? []) as number[];
          expect(m({ field: "attribute:amount", op: "between", value: [lo, hi] }, row)).toBe(
            values.some((v) => v >= lo && v <= hi),
          );
          const list = ["a", "b"];
          if (m({ field: "attribute:tags", op: "includes_all", value: list }, row))
            expect(m({ field: "attribute:tags", op: "any_of", value: list }, row)).toBe(true);
        },
      ),
    );
  });
});

// The fields an Insight may not slice or segment by, each for its reason (schemas K-3).
describe("the fields no Insight slices by", () => {
  it("are exactly these seven", () => {
    const unsliced = Object.entries(builtInFields).flatMap(([subject, fields]) =>
      fields.filter((f) => f.slice === false).map((f) => `${subject}.${f.key}`),
    );
    expect(unsliced.sort()).toEqual(
      [
        "cases.party",
        "cases.record",
        "cases.delivery_failed",
        "cases.no_one_able",
        "cases.following",
        "requirements.case",
        "decisions.case",
      ].sort(),
    );
  });
});
