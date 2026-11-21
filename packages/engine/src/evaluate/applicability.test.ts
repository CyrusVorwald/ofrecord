import type { Applicability, ProcessDefinition, RuleTable, UnaryTests } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { normalize } from "../definition.ts";
import { definitionChanges } from "../definition-changes.ts";
import { definitionSentences } from "../definition-sentences.ts";
import { findings } from "../findings.ts";
import {
  names,
  purchaseRequest,
  references,
  withRequirement,
} from "../fixtures/purchase-request.ts";
import { actors, at, caseWith, decision } from "../fixtures/state.ts";
import { largeOrNew, vendorRisk, withTable } from "../fixtures/tables.ts";
import { expectWritten, name, sampleNames } from "../fixtures/writing.ts";
import type { CaseState, Fact } from "../state.ts";
import { verify } from "../verify.ts";
import { holds, matchesTests, tableResult } from "./applicability.ts";
import { evaluate } from "./index.ts";

const test = (attribute: string, is: UnaryTests): Applicability => ({
  all: [{ attribute, is }],
});
const large = test("amount", [{ op: ">=", value: 25000 }]);
const fresh = test("vendor", ["new"]);
const facts = (amount: Fact, vendor: Fact = null) => ({ amount, vendor });

/** Legal review on a Case with these facts, Vendor named, before Legal review ever opened. */
function legal(
  definition: CaseState["definition"],
  f: Record<string, Fact>,
  formats?: CaseState["names"]["formats"],
) {
  const { legal: _, ...openedAt } = caseWith().openedAt;
  const state = caseWith({
    definition,
    facts: f,
    openedAt,
    names: {
      ...names,
      attributes: { amount: "Amount", vendor: "Vendor", start: "Start" },
      ...(formats ? { formats } : {}),
    },
  });
  return evaluate(state, new Date("2026-05-02T00:00:00Z")).requirements.find(
    (r) => r.id === "legal",
  );
}

describe("applicability composition", () => {
  it("holds any when one part holds, all when every part does, and not when its part does not", () => {
    const table = [
      [facts(30000, "known"), true, false, false],
      [facts(10000, "new"), true, false, true],
      [facts(30000, "new"), true, true, false],
      [facts(10000, "known"), false, false, true],
    ] as const;
    for (const [f, any, both, notLarge] of table) {
      expect(holds(largeOrNew, f, [])).toBe(any);
      expect(holds({ all: [large, fresh] }, f, [])).toBe(both);
      expect(holds({ not: large }, f, [])).toBe(notLarge);
    }
    expect(holds({ any: [{ not: fresh }, large] }, facts(10000, "new"), [])).toBe(false);
  });

  it("an all holds composed parts, so large and new or urgent needs no double negation", () => {
    const urgent = test("urgent", [true]);
    const both = { all: [large, { any: [fresh, urgent] }] };
    expect(
      [
        { amount: 30000, vendor: "new", urgent: false },
        { amount: 30000, vendor: "known", urgent: true },
        { amount: 10000, vendor: "new", urgent: true },
        { amount: 30000, vendor: "known", urgent: false },
      ].map((f) => holds(both, f, [])),
    ).toEqual([true, true, false, false]);
    const tables = [{ ...vendorRisk, hit: "unique" as const }];
    const noResult: Applicability = { table: "risk", is: ["high"] };
    expect(holds({ all: [noResult, large] }, facts(150000, "new"), tables)).toBeUndefined();
    expect(holds({ all: [noResult, { not: large }] }, facts(150000, "new"), tables)).toBe(false);
  });

  it("reads the facts a composed applicability names and explains the parts that settle it", () => {
    const definition = withTable({}, largeOrNew);
    expect(legal(definition, facts(10000, "new"))).toMatchObject({
      status: "blocked",
      whyRequired:
        "Legal review applies when Amount is at least 25,000 or Vendor is new, under Procurement policy. Vendor is new.",
    });
    expect(legal(definition, facts(10000, "known"))).toMatchObject({
      status: "not_applicable",
      whyRequired:
        "Legal review does not apply because Amount is 10,000 and Vendor is known. It applies only when Amount is at least 25,000 or Vendor is new.",
    });
    expect(legal(withTable({}, { not: largeOrNew }), facts(10000, "known"))?.whyRequired).toBe(
      "Legal review applies when Amount is not at least 25,000 and Vendor is not set to new, under Procurement policy. Amount is 10,000 and Vendor is known.",
    );
  });
});

describe("a fact's value in why a requirement applies", () => {
  it("names an amount exact with its currency, and a number at its decimal places", () => {
    const definition = withTable({}, largeOrNew);
    const said = (amount: number, format: { currency?: string; decimal_places?: number }) =>
      legal(definition, facts(amount, "known"), { amount: format })?.whyRequired;
    expect(said(10000.5, { currency: "USD" })).toBe(
      "Legal review does not apply because Amount is 10,000.50 USD and Vendor is known. It applies only when Amount is at least 25,000 or Vendor is new.",
    );
    expect(said(10000.45, { decimal_places: 1 })).toBe(
      "Legal review does not apply because Amount is 10,000.5 and Vendor is known. It applies only when Amount is at least 25,000 or Vendor is new.",
    );
  });
});

describe("ranges and dates", () => {
  it("holds a range between its bounds, leaving out the ends open names", () => {
    const range = (open?: ("from" | "to")[]): UnaryTests => [
      { from: 10, to: 20, ...(open ? { open } : {}) },
    ];
    const at = (open?: ("from" | "to")[]) =>
      [9, 10, 15, 20, 21].map((n) => matchesTests(n, range(open)));
    expect(at()).toEqual([false, true, true, true, false]);
    expect(at(["from"])).toEqual([false, false, true, true, false]);
    expect(at(["to"])).toEqual([false, true, true, false, false]);
    expect(at(["from", "to"])).toEqual([false, false, true, false, false]);
    expect(matchesTests("15", range())).toBe(false);
    expect(matchesTests([5, 15], range())).toBe(true);
  });

  it("compares a date literal with a date fact by day, and a timestamp by its day in UTC", () => {
    const day = { date: "2026-05-01" };
    const facts = [
      "2026-04-30",
      "2026-05-01",
      "2026-05-02",
      "2026-05-01T15:00:00Z",
      "2026-04-30T23:59:59Z",
      "2026-05-01T23:30:00-05:00",
    ];
    const by = (tests: UnaryTests) => facts.map((f) => matchesTests(f, tests));
    expect(by([day])).toEqual([false, true, false, true, false, false]);
    expect(by([{ op: "<", value: day }])).toEqual([true, false, false, false, true, false]);
    expect(by([{ op: "<=", value: day }])).toEqual([true, true, false, true, true, false]);
    expect(by([{ op: ">", value: day }])).toEqual([false, false, true, false, false, true]);
    expect(by([{ op: ">=", value: day }])).toEqual([false, true, true, true, false, true]);
    expect(by([{ from: day, to: { date: "2026-05-02" }, open: ["to"] }])).toEqual([
      false,
      true,
      false,
      true,
      false,
      false,
    ]);
    // Nothing that is not a day compares with one, and a day is not a number.
    for (const f of ["2026-02-30", "soon", 20260501, null])
      expect(matchesTests(f, [{ op: "<=", value: day }])).toBe(false);
    expect(matchesTests(20260501, [{ op: "<=", value: 20260501 }])).toBe(true);
    expect(matchesTests("2026-05-01", ["2026-05-01"])).toBe(true);
    // A time without an offset is read as UTC, whatever the process's time zone, and a day past its month's end is no day.
    expect(matchesTests("2026-05-01T23:30:00", [day])).toBe(true);
    expect(matchesTests("2026-05-01T00:30:00", [day])).toBe(true);
    expect(matchesTests("2026-02-30T00:00:00Z", [{ op: "<=", value: day }])).toBe(false);
    expect(matchesTests("2026-05-01 10:00", [day])).toBe(false);
  });

  it("says a fact a test or a rule compares with a day as its day", () => {
    const since = {
      all: [{ attribute: "start", is: [{ op: ">=", value: { date: "2026-05-01" } }] }],
    };
    expect(
      legal(withTable({}, since as Applicability), { start: "2026-05-03T10:00:00Z" })?.whyRequired,
    ).toBe(
      "Legal review applies when Start is on or after 1 May 2026, under Procurement policy. Start is 3 May 2026.",
    );
    const early = withTable({
      inputs: [{ attribute: "start" }],
      rules: [{ when: [[{ op: "<", value: { date: "2026-06-01" } }]], result: "high" }],
    });
    expect(legal(early, { start: "2026-05-03" })?.whyRequired).toBe(
      "Legal review applies when Vendor risk is high, under Procurement policy. Start is 3 May 2026. Vendor risk is high: rule 1 matched.",
    );
  });
});

describe("rule tables", () => {
  const amounts = (hit: RuleTable["hit"], amount: number, vendor: Fact) =>
    tableResult({ ...vendorRisk, hit }, facts(amount, vendor));

  it("gives a result under each hit policy, and none where the matching rules break it", () => {
    expect(amounts("first", 150000, "new")).toEqual({ result: "high", rules: [0] });
    expect(amounts("unique", 150000, "new")).toEqual({ rules: [0, 1] });
    expect(amounts("unique", 30000, "new")).toEqual({ result: "high", rules: [1] });
    expect(amounts("any", 150000, "new")).toEqual({ result: "high", rules: [0, 1] });
    expect(amounts("any", 150000, "known")).toEqual({ rules: [0, 2] });
    expect(amounts("collect", 150000, "known")).toEqual({ result: ["high", "low"], rules: [0, 2] });
    expect(amounts(undefined, 150000, "new")).toEqual({ rules: [0, 1] });
    expect(amounts("first", 1000, null)).toEqual({ result: "standard", rules: [] });
    // `-` matches whatever its input holds, set or not, as in DMN.
    expect(amounts("first", 150000, null)).toEqual({ result: "high", rules: [0] });
    const bare = { ...vendorRisk, output: { name: "Risk" } };
    expect(tableResult(bare, facts(1000))).toEqual({ result: null, rules: [] });
    const days = {
      ...vendorRisk,
      hit: "collect" as const,
      rules: [
        { when: ["-", "-"] as UnaryTests[], result: { date: "2026-05-01" } },
        { when: ["-", "-"] as UnaryTests[], result: null },
      ],
    };
    expect(tableResult(days, facts(1, "x"))).toEqual({ result: ["2026-05-01"], rules: [0, 1] });
  });

  it("a first-hit table explains the rule it matched", () => {
    expect(legal(withTable(), facts(150000, "new"))?.whyRequired).toBe(
      "Legal review applies when Vendor risk is high, under Procurement policy. Amount is 150,000. Vendor risk is high: rule 1 matched. Purchases of 100,000 or more need legal review.",
    );
    // The table's policies are named with the requirement's.
    expect(legal(withTable({ cites: ["risk-policy"] }), facts(30000, "new"))?.whyRequired).toBe(
      "Legal review applies when Vendor risk is high, under Procurement policy and risk-policy (no version in force today). Amount is 30,000 and Vendor is new. Vendor risk is high: rule 2 matched. New vendors at 25,000 or more need legal review.",
    );
    expect(legal(withTable(), facts(30000, "known"))).toMatchObject({
      status: "not_applicable",
      whyRequired:
        "Legal review does not apply because Amount is 30,000 and Vendor is known. It applies only when Vendor risk is high. Vendor risk is low: rule 3 matched.",
    });
    expect(legal(withTable(), facts(1000, null))?.whyRequired).toBe(
      "Legal review does not apply because Amount is 1,000 and Vendor is not set. It applies only when Vendor risk is high. No rule of Vendor risk matched, so it is standard.",
    );
  });

  it("a unique table two rules match gives no result, so the requirement does not apply", () => {
    const unique = withTable({ hit: "unique" });
    expect(legal(unique, facts(150000, "new"))).toMatchObject({
      status: "not_applicable",
      whyRequired:
        "Legal review does not apply because Amount is 150,000 and Vendor is new. It applies only when Vendor risk is high. Vendor risk has no result: rules 1 and 2 match, and only one may.",
    });
    // No result has no answer, so neither `not` nor a test for no value makes it apply.
    for (const appliesWhen of [
      { not: { table: "risk", is: ["high"] } },
      { table: "risk", is: [null] },
    ] as Applicability[])
      expect(legal(withTable({ hit: "unique" }, appliesWhen), facts(150000, "new"))?.status).toBe(
        "not_applicable",
      );
    expect(legal(withTable({ hit: "any" }), facts(150000, "known"))?.whyRequired).toBe(
      "Legal review does not apply because Amount is 150,000 and Vendor is known. It applies only when Vendor risk is high. Vendor risk has no result: rules 1 and 3 match with different results.",
    );
  });

  it("carries no result through not and any, unless another part of an any holds", () => {
    const noResult: Applicability = { table: "risk", is: ["high"] };
    const tables = [{ ...vendorRisk, hit: "unique" as const }];
    const f = facts(150000, "new");
    expect(holds(noResult, f, tables)).toBeUndefined();
    expect(holds({ not: noResult }, f, tables)).toBeUndefined();
    expect(holds({ any: [noResult, large] }, f, tables)).toBe(true);
    expect(holds({ any: [noResult, { not: large }] }, f, tables)).toBeUndefined();
    expect(holds({ table: "missing", is: "-" }, f, tables)).toBeUndefined();
    expect(
      holds({ table: "risk", is: ["high", "low"] }, facts(150000, "known"), [vendorRisk]),
    ).toBe(true);
  });

  it("names a fact once when a test and a table both read it", () => {
    const both = withTable({}, { any: [large, { table: "risk", is: ["high"] }] });
    expect(legal(both, facts(150000, "new"))?.whyRequired).toBe(
      "Legal review applies when Amount is at least 25,000 or Vendor risk is high, under Procurement policy. Amount is 150,000. Vendor risk is high: rule 1 matched. Purchases of 100,000 or more need legal review.",
    );
  });

  it("a collect table's result passes a test when one of its results does", () => {
    const collect = withTable({ hit: "collect" }, { table: "risk", is: ["low"] });
    expect(legal(collect, facts(150000, "known"))?.whyRequired).toBe(
      "Legal review applies when Vendor risk is low, under Procurement policy. Amount is 150,000 and Vendor is known. Vendor risk is high and low: rules 1 and 3 matched. Purchases of 100,000 or more need legal review.",
    );
  });

  it("names the inputs any matched rule tests, and every input when the table has no result", () => {
    // Rules 1 and 2 match: rule 1 tests Amount alone, rule 2 Amount and Vendor.
    const collect = withTable({ hit: "collect" });
    expect(legal(collect, facts(150000, "new"))?.whyRequired).toMatch(
      /under Procurement policy\. Amount is 150,000 and Vendor is new\. Vendor risk is high and high: rules 1 and 2 matched\./,
    );
    // Two rules that test Amount alone disagree, so the table has no result and names Vendor too.
    const split = withTable({
      hit: "any",
      rules: [
        { when: [[{ op: ">=", value: 100000 }], "-"], result: "high" },
        { when: [[{ op: ">=", value: 50000 }], "-"], result: "low" },
      ],
    });
    expect(legal(split, facts(150000, "new"))?.whyRequired).toBe(
      "Legal review does not apply because Amount is 150,000 and Vendor is new. It applies only when Vendor risk is high. Vendor risk has no result: rules 1 and 2 match with different results.",
    );
  });

  it("a decision on a requirement that reads a table needs reconfirmation when one of the table's inputs changes", () => {
    const definition = withTable();
    const state = caseWith({
      definition,
      facts: facts(30000, "new"),
      decisions: [
        decision(2, "documents", "ana", { outcome: "Submit" }),
        decision(3, "legal", "lee"),
      ],
      factChanges: [{ attribute: "vendor", sequence: 4, at: new Date("2026-05-01T13:00:00Z") }],
      lastSequence: 4,
    });
    const r = evaluate(state, new Date("2026-05-02T00:00:00Z")).requirements.find(
      (x) => x.id === "legal",
    );
    expect(r?.status).toBe("needs_reconfirmation");
  });

  it("reads two tables and explains only the part that settles an any", () => {
    const other = { ...vendorRisk, id: "size", name: "Size", hit: "first" as const };
    const two = {
      ...withTable(
        {},
        { any: [large, { table: "risk", is: ["high"] }, { table: "size", is: ["high"] }] },
      ),
      tables: [vendorRisk, other],
    };
    expect(
      normalize(two)
        .requirements.get("legal")
        ?.tables.map((t) => t.id),
    ).toEqual(["risk", "size"]);
    expect(legal(two, facts(30000, "known"))?.whyRequired).toBe(
      "Legal review applies when Amount is at least 25,000, Vendor risk is high, or Size is high, under Procurement policy. Amount is 30,000.",
    );
  });
});

describe("matchesTests", () => {
  it("matches a fact against unary tests", () => {
    const cases: [
      Parameters<typeof matchesTests>[0],
      Parameters<typeof matchesTests>[1],
      boolean,
    ][] = [
      [null, "-", false],
      [[], "-", false],
      ["a", "-", true],
      [null, [null], true],
      [[], [null], true],
      ["a", [null], false],
      ["b", ["a", "b"], true],
      [["x", "a"], ["a"], true],
      ["a", { not: ["a"] }, false],
      ["b", { not: ["a"] }, true],
      [5, [{ op: "<=", value: 5 }], true],
      [6, [{ op: "<=", value: 5 }], false],
      [[0, 2], [{ op: ">", value: 1 }], true],
      [null, ["a"], false],
      // Each comparison at its boundary, and only a number compared with a number.
      [4, [{ op: "<", value: 5 }], true],
      [5, [{ op: "<", value: 5 }], false],
      [6, [{ op: ">", value: 5 }], true],
      [5, [{ op: ">", value: 5 }], false],
      [4, [{ op: ">", value: 5 }], false],
      [5, [{ op: ">=", value: 5 }], true],
      [4, [{ op: ">=", value: 5 }], false],
      ["4", [{ op: "<", value: 5 }], false],
      ["a", ["a"], true],
      [["a"], ["b"], false],
      [["x"], [null], false],
      [["x"], "-", true],
      ["a", ["b"], false],
      ["a", { not: ["a", "b"] }, false],
    ];
    expect(cases.map(([fact, tests]) => matchesTests(fact, tests))).toEqual(cases.map((c) => c[2]));
  });
});

describe("how composed applicability is said", () => {
  it("writes the sentences of composed applicability, ranges, dates, and rule tables by the rules", () => {
    const table = "Vendor Case Table";
    const refs = {
      ...references,
      attributes: [
        ...references.attributes,
        { slug: "start", name: name.attribute, type: "date" as const },
      ],
    };
    const tabled = (patch: Partial<RuleTable> = {}, appliesWhen?: Applicability) =>
      withTable(
        { name: table, output: { name: name.field, otherwise: "standard" }, ...patch },
        appliesWhen,
      );
    const dated = withRequirement("legal", {
      appliesWhen: {
        any: [
          largeOrNew,
          {
            not: {
              all: [
                { attribute: "start", is: [{ op: ">=", value: { date: "2026-05-01" } }] },
                { attribute: "amount", is: [{ from: 0, to: 100, open: ["from", "to"] }] },
              ],
            },
          },
        ],
      },
    });
    const large = { attribute: "amount", is: [{ op: ">=" as const, value: 25000 }] };
    const fresh = { attribute: "vendor", is: ["new"] };
    const may = {
      from: { date: "2026-05-01" },
      to: { date: "2026-05-31" },
      open: ["from" as const],
    };
    const mixed = (appliesWhen: Applicability) =>
      definitionSentences(withRequirement("legal", { appliesWhen }), refs).requirements.legal;
    const definitions = [
      definitionSentences(dated, refs).requirements.legal,
      mixed({
        all: [
          large,
          { any: [{ all: [fresh] }, { not: { all: [{ attribute: "start", is: [may] }] } }] },
        ],
      }),
      mixed({ any: [{ all: [large, fresh, { attribute: "start", is: "-" }] }, { all: [fresh] }] }),
      definitionSentences(tabled(), refs).requirements.legal,
      ...(["unique", "any", "first", "collect"] as const).map(
        (hit) =>
          definitionSentences(tabled({ hit, output: { name: name.field } }), refs).tables?.risk,
      ),
      definitionSentences(tabled(), refs).tables?.risk,
    ] as string[];
    const changes = [
      ...definitionChanges(purchaseRequest, tabled(), refs),
      ...definitionChanges(
        tabled(),
        tabled({ hit: "unique", rules: [], cites: ["procurement-policy"] }),
        refs,
      ),
      ...definitionChanges(tabled(), { ...tabled({}, largeOrNew), tables: [] }, refs),
      ...definitionChanges(tabled({ cites: ["procurement-policy"] }), tabled(), refs),
      // No hit policy is `unique`, so naming it changes nothing.
      ...definitionChanges(tabled({ hit: undefined }), tabled({ hit: "unique" }), refs),
    ];
    const why = (definition: ProcessDefinition, facts: Record<string, Fact>) => {
      const { legal: _, ...openedAt } = caseWith().openedAt;
      const s = caseWith({
        definition,
        facts,
        openedAt,
        names: { ...names, attributes: { amount: name.attribute, vendor: name.field } },
      });
      return evaluate(s, at(2), actors.lee, "lee").requirements.find((r) => r.id === "legal")
        ?.whyRequired as string;
    };
    const reason = "Large Records Policy purchases need a second look.";
    const reasoned = tabled({
      rules: [
        { ...(vendorRisk.rules[0] as RuleTable["rules"][number]), reason },
        ...vendorRisk.rules.slice(1),
      ],
    });
    const explanations = [
      why(reasoned, { amount: 150000, vendor: "new" }),
      why(tabled(), { amount: 30000, vendor: "known" }),
      why(tabled(), { amount: 1, vendor: null }),
      why(tabled({ hit: "unique" }), { amount: 150000, vendor: "new" }),
      why(tabled({ hit: "any" }), { amount: 150000, vendor: "known" }),
      why(withRequirement("legal", { appliesWhen: largeOrNew }), { amount: 1, vendor: "new" }),
    ];
    const found = [
      findings.unknownReference(table, "region"),
      findings.testTypeMismatch(table, name.attribute, "a date"),
      ...verify({ ...tabled(), tables: [vendorRisk, vendorRisk] }, refs).findings.map(
        (f) => f.message,
      ),
    ].map((f) => (typeof f === "string" ? f : f.message));
    const sentences = [...definitions, ...changes, ...explanations, ...found];
    expect(sentences).toEqual([
      `Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, Vendor is new, ${name.attribute} is not on or after 1 May 2026, or Amount is not from 0 (not included) to 100 (not included), under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.`,
      `Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000 and either Vendor is new or ${name.attribute} is not from 2 May 2026 to 31 May 2026, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.`,
      `Legal review: a review by anyone with the Legal role, after Quote, when all of Amount is at least 25,000, Vendor is new, and ${name.attribute} is set, or Vendor is new, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.`,
      "Legal review: a review by anyone with the Legal role, after Quote, when Vendor Case Table is high, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.",
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the one rule that matches.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the rules that match, which must agree.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the first rule that matches.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by every rule that matches.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the first rule that matches, or standard when none matches.`,
      `Legal review now applies when ${table} is high.`,
      `${table} added: a rule table giving ${name.field} from Amount and Vendor by the first rule that matches, or standard when none matches.`,
      `${table} is now a rule table giving ${name.field} from Amount and Vendor by the one rule that matches, or standard when none matches.`,
      `The rules of ${table} changed.`,
      `${table} now cites Procurement policy.`,
      "Legal review now applies when Amount is at least 25,000 or Vendor is new.",
      `${table} removed.`,
      `${table} no longer cites Procurement policy.`,
      `Legal review applies when ${table} is high, under Procurement policy. ${name.attribute} is 150,000. ${table} is high: rule 1 matched. ${reason}`,
      `Legal review does not apply because ${name.attribute} is 30,000 and ${name.field} is known. It applies only when ${table} is high. ${table} is low: rule 3 matched.`,
      `Legal review does not apply because ${name.attribute} is 1 and ${name.field} is not set. It applies only when ${table} is high. No rule of ${table} matched, so it is standard.`,
      `Legal review does not apply because ${name.attribute} is 150,000 and ${name.field} is new. It applies only when ${table} is high. ${table} has no result: rules 1 and 2 match, and only one may.`,
      `Legal review does not apply because ${name.attribute} is 150,000 and ${name.field} is known. It applies only when ${table} is high. ${table} has no result: rules 1 and 3 match with different results.`,
      `Legal review applies when ${name.attribute} is at least 25,000 or ${name.field} is new, under Procurement policy. ${name.field} is new.`,
      `${table} refers to region, which does not exist.`,
      `${table} compares ${name.attribute} with a date, which it is not.`,
      "Two tables share the id risk.",
      "Budget review could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.",
      "Legal review could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.",
      "Approval could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.",
      "Legal review applies when Vendor risk is high, under Procurement policy.",
      "Every approved case passes Legal review.",
      "Separation of duties is enforced when each decision is made. Whether enough eligible people exist is not verified.",
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      table,
      "Vendor risk",
      "Legal review",
      "Quote",
      "Procurement policy",
      "Legal",
    ]);
  });
});
