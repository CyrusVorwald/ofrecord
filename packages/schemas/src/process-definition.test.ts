import { describe, expect, it } from "vitest";
import { named } from "./inputs.ts";
import { NewProcessDefinition, ProcessDefinition, Requirement } from "./process-definition.ts";

// named()'s sentences, pinned once where they are made (inputs.test.ts); here, where each reaches.
const nameSays = {
  empty: named().safeParse(" ").error?.issues[0]?.message,
  long: named().safeParse("n".repeat(201)).error?.issues[0]?.message,
  broken: named().safeParse("a\nb").error?.issues[0]?.message,
};

const example = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Quote and justification",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
      requires: { documents: [{ type: "quote" }, { type: "justification" }] },
    },
    {
      id: "budget",
      name: "Budget review",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      cites: ["procurement-policy"],
      deadlineHours: 72,
    },
    {
      id: "legal",
      name: "Legal review",
      kind: "review",
      enforcement: "mandatory",
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
      cites: ["procurement-policy"],
    },
    {
      id: "approval",
      name: "Approval",
      kind: "approval",
      dependsOn: ["reviewed"],
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
      distinctFrom: ["documents"],
      cites: ["delegation-of-authority"],
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents"] },
        { name: "Reject", effect: "rejects" },
      ],
    },
  ],
  stages: [
    {
      id: "review",
      name: "Review",
      requirements: ["documents", "budget", "legal"],
      completesAt: "reviewed",
    },
    {
      id: "decision",
      name: "Decision",
      requirements: ["approval"],
      entersWhen: "reviewed",
      completesAt: "approved",
    },
  ],
  milestones: [
    { id: "reviewed", name: "Reviewed", requires: ["documents", "budget", "legal"] },
    { id: "approved", name: "Approved", requires: ["approval"], final: "approved" },
  ],
};

const withRequirement = (patch: Record<string, unknown>) => ({
  ...example,
  requirements: [{ ...example.requirements[0], ...patch }, ...example.requirements.slice(1)],
});

describe("ProcessDefinition", () => {
  it("accepts the purchase request example", () => {
    expect(ProcessDefinition.safeParse(example).success).toBe(true);
  });

  it("accepts a count, named members, negated and blank tests, and an impact policy", () => {
    const definition = {
      ...withRequirement({
        satisfiedBy: { atLeast: 2 },
        assignment: { members: ["a@example.org"] },
        appliesWhen: {
          all: [
            { attribute: "amount", is: { not: [{ op: "<", value: 5 }, 10] } },
            { attribute: "vendor", is: "-" },
          ],
        },
        requires: {
          documents: [{ type: "quote", min: 2, role: "primary" }],
          evidence: { min: 2 },
        },
      }),
      impact: {
        onFactChange: "keep",
        perRequirement: { documents: { onEvidenceSuperseded: "reconfirm" } },
      },
    };
    expect(ProcessDefinition.safeParse(definition).success).toBe(true);
    expect(
      ProcessDefinition.safeParse(withRequirement({ satisfiedBy: { all: true } })).success,
    ).toBe(true);
  });

  it("accepts requires.forms and plannableBy (2)", () => {
    const definition = withRequirement({
      requires: { forms: ["vendor-questionnaire"] },
      discretionary: true,
      plannableBy: ["Requester"],
    });
    expect(ProcessDefinition.safeParse(definition).success).toBe(true);
  });

  it("accepts a deadline counted from a fact and an escalation", () => {
    expect(
      ProcessDefinition.safeParse(
        withRequirement({
          deadlineFrom: { fact: "audit-accepted", months: 6, days: 0 },
          escalation: { afterHours: 48, to: { role: "Finance lead" } },
        }),
      ).success,
    ).toBe(true);
  });

  it("accepts a veto and strict enforcement", () => {
    expect(
      ProcessDefinition.safeParse(
        withRequirement({
          enforcement: "strict",
          outcomes: [{ name: "Veto", effect: "vetoes" }],
        }),
      ).success,
    ).toBe(true);
  });

  it("says in plain words what a condition needs (2)", () => {
    const condition = {
      text: "Name what the vendor must send.",
      owner: { role: "Requester" },
      requires: { evidence: { min: 1 } },
      verifier: { role: "Legal" },
      blocks: { milestone: "approved" },
    };
    const issues = (patch: Record<string, unknown>) =>
      ProcessDefinition.safeParse(
        withRequirement({
          outcomes: [
            {
              name: "Approve",
              effect: "satisfies_with_condition",
              condition: { ...condition, ...patch },
            },
          ],
        }),
      ).error?.issues.map((i) => [i.path.slice(4).join("."), i.message]);
    expect(issues({})).toBeUndefined();
    expect(issues({ blocks: { closure: true } })).toBeUndefined();
    expect(issues({ text: "", requires: { evidence: { min: 0 } } })).toEqual([
      ["condition.text", "Enter a hint."],
      ["condition.requires.evidence.min", "Too small: expected number to be >=1"],
    ]);
    expect(issues({ blocks: { milestone: "" } })).toEqual([
      ["condition.blocks.milestone", "Choose a milestone."],
    ]);
    expect(issues({ blocks: { closure: false } })?.[0]?.[0]).toBe("condition.blocks");
  });

  it("rejects a definition without an intake form", () => {
    const { intake: _intake, ...rest } = example;
    expect(ProcessDefinition.safeParse(rest).success).toBe(false);
  });

  it("accepts composed applicability, an all holding parts, ranges, days, and rule tables (2)", () => {
    const table = {
      id: "risk",
      name: "Vendor risk",
      inputs: [{ attribute: "amount", values: [{ from: 0, to: 100, open: ["to"] }] }],
      output: { name: "Risk", values: ["high", { date: "2026-05-01" }], otherwise: null },
      hit: "collect",
      rules: [{ when: [[{ op: ">=", value: 100 }]], result: "high", reason: "Large." }],
      cites: ["procurement-policy"],
    };
    const appliesWhen = {
      any: [
        {
          not: {
            all: [
              { attribute: "start", is: [{ date: "2024-02-29" }] },
              { table: "risk", is: ["high"] },
            ],
          },
        },
        {
          table: "risk",
          is: { not: [{ from: { date: "2024-01-01" }, to: { date: "2024-12-31" } }] },
        },
      ],
    };
    const definition = { ...withRequirement({ appliesWhen }), tables: [table] };
    expect(ProcessDefinition.parse(definition)).toEqual(definition);
  });

  it("says in plain words what a day, a table's name, and a rule's tests need", () => {
    const result = ProcessDefinition.safeParse({
      ...withRequirement({
        appliesWhen: {
          any: [
            { all: [{ attribute: "start", is: [{ date: "2026-02-30" }] }] },
            { table: "", is: "-" },
            { all: [{ attribute: "amount", is: [{ from: 2, to: 1 }] }] },
          ],
        },
      }),
      tables: [
        {
          id: "risk",
          name: "",
          inputs: [{ attribute: "amount" }],
          output: { name: "Risk" },
          rules: [{ when: ["-"], result: "high" }],
        },
      ],
    });
    expect(result.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [
        ["requirements", 0, "appliesWhen", "any", 0, "all", 0, "is", 0, "date"],
        "Enter a day as YYYY-MM-DD.",
      ],
      [["requirements", 0, "appliesWhen", "any", 1, "table"], "Choose a table."],
      [
        ["requirements", 0, "appliesWhen", "any", 2, "all", 0, "is", 0],
        "The range's start is after its end.",
      ],
      [["tables", 0, "name"], nameSays.empty],
    ]);
    const short = ProcessDefinition.safeParse({
      ...example,
      tables: [
        {
          id: "risk",
          name: "Vendor risk",
          inputs: [{ attribute: "amount" }],
          output: { name: "Risk" },
          rules: [
            { when: ["-"], result: "low" },
            { when: [], result: "high" },
          ],
        },
      ],
    });
    expect(short.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["tables", 0, "rules"], "Each rule tests every input once."],
    ]);
  });

  it("accepts a Party's people as an assignment policy, by its Attribute's slug (2)", () => {
    expect(
      ProcessDefinition.safeParse(withRequirement({ assignment: { partyAttribute: "party" } }))
        .success,
    ).toBe(true);
    const empty = ProcessDefinition.safeParse(
      withRequirement({ assignment: { partyAttribute: "" } }),
    );
    expect(empty.error?.issues.map((i) => i.message)).toContain("Choose a party attribute.");
  });

  it.each([
    ["eachOffice", withRequirement({ satisfiedBy: { eachOffice: true } })],
    ["offices", withRequirement({ assignment: { offices: ["x"] } })],
    ["table", withRequirement({ assignment: { table: "t" } })],
    ["agent", withRequirement({ assignment: { agent: "bot" } })],
    ["any applicability", withRequirement({ appliesWhen: { any: [] } })],
    [
      "an empty test list",
      withRequirement({ appliesWhen: { all: [{ attribute: "amount", is: [] }] } }),
    ],
    ["a count of 0", withRequirement({ satisfiedBy: { atLeast: 0 } })],
    ["all that is not true", withRequirement({ satisfiedBy: { all: false } })],
    ["a deadline of 0 hours", withRequirement({ deadlineHours: 0 })],
    [
      "a fact deadline of fractional months",
      withRequirement({ deadlineFrom: { fact: "when", months: 1.5 } }),
    ],
    [
      "a fact deadline of negative days",
      withRequirement({ deadlineFrom: { fact: "when", days: -1 } }),
    ],
    [
      "an escalation after 0 hours",
      withRequirement({ escalation: { afterHours: 0, to: { role: "x" } } }),
    ],
    [
      "an escalation to an office",
      withRequirement({ escalation: { afterHours: 1, to: { offices: ["x"] } } }),
    ],
    ["an empty outcome list", withRequirement({ outcomes: [] })],
    ["an impact effect not offered", { ...example, impact: { onFactChange: "drop" } }],
    ["an unknown impact trigger", { ...example, impact: { extra: "keep" } }],
    [
      "an unknown impact trigger on a requirement",
      { ...example, impact: { perRequirement: { documents: { extra: "keep" } } } },
    ],
    [
      "a table without inputs",
      {
        ...example,
        tables: [{ id: "t", name: "T", inputs: [], output: { name: "O" }, rules: [] }],
      },
    ],
    [
      "a hit policy not offered",
      {
        ...example,
        tables: [
          {
            id: "t",
            name: "T",
            inputs: [{ attribute: "a" }],
            output: { name: "O" },
            hit: "priority",
            rules: [],
          },
        ],
      },
    ],
    [
      "a range bound that is text",
      withRequirement({
        appliesWhen: { all: [{ attribute: "amount", is: [{ from: "a", to: 2 }] }] },
      }),
    ],
    [
      "an open end not offered",
      withRequirement({
        appliesWhen: { all: [{ attribute: "amount", is: [{ from: 1, to: 2, open: ["both"] }] }] },
      }),
    ],
    [
      "a day with a time",
      withRequirement({
        appliesWhen: { all: [{ attribute: "when", is: [{ date: "2024-01-01T10:00:00Z" }] }] },
      }),
    ],
    [
      "a range that starts after it ends",
      withRequirement({
        appliesWhen: { all: [{ attribute: "amount", is: [{ from: 2, to: 1 }] }] },
      }),
    ],
    [
      "an ordered comparison with no value",
      withRequirement({
        appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">", value: null }] }] },
      }),
    ],
    [
      "an ordered comparison with text",
      withRequirement({
        appliesWhen: { all: [{ attribute: "amount", is: [{ op: "<", value: "5" }] }] },
      }),
    ],
  ])("rejects %s", (_name, definition) => {
    const result = ProcessDefinition.safeParse(definition);
    expect(result.success).toBe(false);
  });

  it("says in plain words what an empty intake, name, role, attribute, or milestone, or a deadline of 0, needs", () => {
    const result = ProcessDefinition.safeParse({
      ...withRequirement({
        name: "",
        assignment: { role: "" },
        appliesWhen: { all: [{ attribute: "", is: [1] }] },
        deadlineHours: 0,
      }),
      intake: "",
      stages: [{ id: "s", name: "", requirements: [], completesAt: "" }],
      milestones: [{ id: "m", name: "", requires: [] }],
    });
    expect(result.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["intake"], "Choose an intake form."],
      [["requirements", 0, "name"], nameSays.empty],
      [["requirements", 0, "appliesWhen", "all", 0, "attribute"], "Choose an attribute."],
      [["requirements", 0, "assignment", "role"], "Choose a role."],
      [["requirements", 0, "deadlineHours"], "A deadline is a number of hours above 0."],
      [["stages", 0, "name"], nameSays.empty],
      [["stages", 0, "completesAt"], "Choose a milestone."],
      [["milestones", 0, "name"], nameSays.empty],
    ]);
    const unassigned = ProcessDefinition.safeParse(withRequirement({ assignment: {} }));
    expect(unassigned.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["requirements", 0, "assignment"], "Choose a role."],
    ]);
    const blank = ProcessDefinition.safeParse(withRequirement({ assignment: { members: [""] } }));
    expect(blank.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["requirements", 0, "assignment", "members", 0], "Enter a member's email."],
    ]);
    // A count past a century would overflow the calendar, so a save is refused above it.
    const far = ProcessDefinition.safeParse(
      withRequirement({ deadlineFrom: { fact: "when", months: 1201, days: 36601 } }),
    );
    expect(far.error?.issues.map((i) => [i.path.at(-1), i.message])).toEqual([
      ["months", "Enter 1,200 or fewer months."],
      ["days", "Enter 36,600 or fewer days."],
    ]);
    const hourless = ProcessDefinition.safeParse(
      withRequirement({ escalation: { to: { role: "x" } } }),
    );
    expect(hourless.error?.issues.map((i) => i.message)).toEqual([
      "An escalation waits a number of hours above 0.",
    ]);
    expect(
      ProcessDefinition.safeParse(
        withRequirement({ deadlineFrom: { fact: "when", months: 1200, days: 36600 } }),
      ).success,
    ).toBe(true);
  });
});

describe("a definition's names as an author gives them", () => {
  const issues = (definition: unknown) =>
    NewProcessDefinition.safeParse(definition).error?.issues.map((i) => [i.path, i.message]);

  it("are trimmed, not blank, and at most 200 characters", () => {
    expect(issues({ ...example, name: "   " })).toEqual([[["name"], nameSays.empty]]);
    const requirements = example.requirements.map((r, i) =>
      i ? r : { ...r, name: "n".repeat(201) },
    );
    expect(issues({ ...example, requirements })).toEqual([
      [["requirements", 0, "name"], nameSays.long],
    ]);
    const stages = [{ ...example.stages[0], name: "  " }];
    expect(issues({ ...example, stages })).toEqual([[["stages", 0, "name"], nameSays.empty]]);
    const milestones = example.milestones.map((m, i) => (i ? m : { ...m, name: "a\nb" }));
    expect(issues({ ...example, milestones })).toEqual([
      [["milestones", 0, "name"], nameSays.broken],
    ]);
    expect(NewProcessDefinition.parse({ ...example, name: "  Review  " }).name).toBe("Review");
  });
});

describe("a stored definition's names", () => {
  it("read as they were saved, before the names had their rule", () => {
    const long = "n".repeat(300);
    const stored = {
      ...example,
      name: "   ",
      requirements: example.requirements.map((r, i) => (i ? r : { ...r, name: long })),
      milestones: example.milestones.map((m, i) => (i ? m : { ...m, name: "a\nb" })),
    };
    expect(ProcessDefinition.parse(stored)).toEqual(stored);
    expect(Requirement.parse({ ...example.requirements[0], name: long }).name).toBe(long);
  });
});

const check = (patch: Record<string, unknown> = {}) => ({
  id: "c",
  name: "Vendor on the quote",
  question: "Does the quote name the vendor?",
  answer: { type: "yes_no" },
  reads: [{ document: "quote" }],
  setting: "advise",
  ...patch,
});
const withChecks = (checks: unknown[], rest: Record<string, unknown> = {}) => ({
  ...withRequirement({ checks }),
  ...rest,
});

describe("checks on a process definition", () => {
  it("accepts a check on a form, a document type, and a requirement, with every answer and input kind, and return asks", () => {
    const definition = withChecks(
      [
        check({
          answer: {
            type: "choice",
            choices: [
              { id: "a", label: "Matches" },
              { id: "b", label: "Differs" },
            ],
            expect: ["a"],
          },
          reads: [{ document: "quote", role: "primary" }, { returnReason: true }],
          setting: "decide",
          threshold: 0.9,
          sample: 0.2,
          advice: "Attach the signed quote.",
        }),
        check({ id: "s", answer: { type: "score", min: 1, max: 5, expectAtLeast: 3 } }),
        check({
          id: "v",
          answer: { type: "value", of: "date", compare: { op: "=", with: { field: "due" } } },
          reads: [{ fact: "amount" }],
        }),
      ],
      {
        forms: [
          {
            form: "purchase-request",
            checks: [
              check({ id: "f", answer: { type: "yes_no", expect: "no" }, reads: [{ field: "x" }] }),
            ],
          },
        ],
        documentTypes: [
          {
            type: "quote",
            checks: [
              check({
                id: "d",
                setting: "require",
                answer: {
                  type: "value",
                  of: "amount",
                  compare: { op: ">=", with: { fact: "amount" }, within: 0 },
                },
              }),
            ],
          },
        ],
        returnAsks: { setting: "advise" },
      },
    );
    expect(ProcessDefinition.parse(definition)).toEqual(definition);
    expect(NewProcessDefinition.parse(definition)).toEqual(definition);
  });

  it("leaves to verification what verification finds", () => {
    const definition = withChecks(
      [
        check({ reads: [] }),
        check({ setting: "decide", threshold: 1.5, sample: -1 }),
        check({ setting: "decide" }),
        check({ answer: { type: "choice", choices: [{ id: "a", label: "A" }], expect: ["z"] } }),
        check({ answer: { type: "score", min: 5, max: 1, expectAtLeast: 9 } }),
      ],
      { forms: [{ form: "elsewhere", checks: [check({ setting: "decide" })] }] },
    );
    expect(ProcessDefinition.safeParse(definition).success).toBe(true);
    expect(NewProcessDefinition.safeParse(definition).success).toBe(true);
  });

  it.each([
    ["a setting of off", withChecks([check({ setting: "off" })])],
    ["an unknown answer type", withChecks([check({ answer: { type: "text" } })])],
    [
      "an expected answer not offered",
      withChecks([check({ answer: { type: "yes_no", expect: "maybe" } })]),
    ],
    [
      "an operator not offered",
      withChecks([
        check({
          answer: { type: "value", of: "number", compare: { op: "!=", with: { fact: "a" } } },
        }),
      ]),
    ],
    [
      "a value of a kind not offered",
      withChecks([
        check({ answer: { type: "value", of: "text", compare: { op: "=", with: { fact: "a" } } } }),
      ]),
    ],
    [
      "a comparison with two sources",
      withChecks([
        check({
          answer: {
            type: "value",
            of: "number",
            compare: { op: "=", with: { fact: "a", field: "b" } },
          },
        }),
      ]),
    ],
    [
      "a negative within",
      withChecks([
        check({
          answer: {
            type: "value",
            of: "number",
            compare: { op: "=", with: { fact: "a" }, within: -1 },
          },
        }),
      ]),
    ],
    [
      "a choice with an empty id",
      withChecks([
        check({ answer: { type: "choice", choices: [{ id: "", label: "A" }], expect: [] } }),
      ]),
    ],
    [
      "a choice with an empty label",
      withChecks([
        check({ answer: { type: "choice", choices: [{ id: "a", label: "" }], expect: [] } }),
      ]),
    ],
    ["an input with two keys", withChecks([check({ reads: [{ field: "a", fact: "b" }] })])],
    ["an empty field", withChecks([check({ reads: [{ field: "" }] })])],
    ["an empty fact", withChecks([check({ reads: [{ fact: "" }] })])],
    ["an empty document type", withChecks([check({ reads: [{ document: "" }] })])],
    ["an empty role", withChecks([check({ reads: [{ document: "quote", role: "" }] })])],
    [
      "a comparison with an empty field",
      withChecks([
        check({
          answer: { type: "value", of: "number", compare: { op: "=", with: { field: "" } } },
        }),
      ]),
    ],
    [
      "a comparison with an empty fact",
      withChecks([
        check({
          answer: { type: "value", of: "number", compare: { op: "=", with: { fact: "" } } },
        }),
      ]),
    ],
    ["a return reason of false", withChecks([check({ reads: [{ returnReason: false }] })])],
    ["an unknown key on a check", withChecks([check({ model: "x" })])],
    ["an empty check id", withChecks([check({ id: "" })])],
    ["return asks set to decide", { ...example, returnAsks: { setting: "decide" } }],
    ["a forms entry without checks", { ...example, forms: [{ form: "purchase-request" }] }],
    ["a forms entry with an empty form", { ...example, forms: [{ form: "", checks: [] }] }],
    [
      "a document type entry with an empty type",
      { ...example, documentTypes: [{ type: "", checks: [] }] },
    ],
  ])("rejects %s", (_name, definition) => {
    expect(ProcessDefinition.safeParse(definition).success).toBe(false);
  });

  it("says in plain words what an empty check name or question needs", () => {
    const result = ProcessDefinition.safeParse(withChecks([check({ name: "", question: "" })]));
    expect(result.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["requirements", 0, "checks", 0, "name"], nameSays.empty],
      [["requirements", 0, "checks", 0, "question"], "Enter a question."],
    ]);
  });

  it("says in plain words what a score's empty bound, an empty comparison, and a margin below 0 need", () => {
    const result = ProcessDefinition.safeParse(
      withChecks([
        check({ answer: { type: "score", max: 5, expectAtLeast: 3 } }),
        check({
          answer: { type: "value", of: "number", compare: { op: "=", with: { field: "" } } },
        }),
        check({
          answer: {
            type: "value",
            of: "number",
            compare: { op: "=", with: { field: "a" }, within: -1 },
          },
        }),
      ]),
    );
    expect(result.error?.issues.map((i) => [i.path.slice(3).join("."), i.message])).toEqual([
      ["0.answer.min", "Enter a number."],
      ["1.answer.compare.with.field", "Choose a field or fact."],
      ["2.answer.compare.within", "Within is 0 or more."],
    ]);
  });
});

describe("a definition's checks as an author gives them", () => {
  const issues = (definition: unknown) =>
    NewProcessDefinition.safeParse(definition).error?.issues.map((i) => [i.path, i.message]);
  const at = ["requirements", 0, "checks", 0];

  it("trim the name, question, and advice, and hold them to their lengths", () => {
    const parsed = NewProcessDefinition.parse(
      withChecks([check({ name: "  Vendor  ", question: " Is it? ", advice: " Fix it. " })]),
    );
    expect(parsed.requirements[0]?.checks?.[0]).toMatchObject({
      name: "Vendor",
      question: "Is it?",
      advice: "Fix it.",
    });
    expect(issues(withChecks([check({ name: "n".repeat(201) })]))).toEqual([
      [[...at, "name"], nameSays.long],
    ]);
    expect(
      issues(
        withChecks([
          check({ name: "n".repeat(200), question: "q".repeat(300), advice: "a".repeat(300) }),
        ]),
      ),
    ).toBeUndefined();
    expect(issues(withChecks([check({ question: "q".repeat(301) })]))).toEqual([
      [[...at, "question"], "A question is at most 300 characters."],
    ]);
    expect(issues(withChecks([check({ advice: "a".repeat(301) })]))).toEqual([
      [[...at, "advice"], "Advice is at most 300 characters."],
    ]);
    const blank = NewProcessDefinition.parse(withChecks([check({ advice: "  " })]));
    expect(blank.requirements[0]?.checks?.[0]?.advice).toBeUndefined();
  });

  it("keep the id steering-probe for the product's own check", () => {
    expect(issues(withChecks([check({ id: "steering-probe" })]))).toEqual([
      [[...at, "id"], "The id steering-probe is kept for the product's own check."],
    ]);
    expect(issues(withChecks([check({ id: "steering-probes" })]))).toBeUndefined();
    expect(issues(withChecks([check({ id: "" })]))).toEqual([
      [[...at, "id"], "Too small: expected string to have >=1 characters"],
    ]);
    expect(ProcessDefinition.safeParse(withChecks([check({ id: "steering-probe" })])).success).toBe(
      true,
    );
  });

  it("read each input once and offer at most 20 inputs and 20 choices, each label at most 100", () => {
    const choices = (n: number, label = "A") =>
      check({
        answer: {
          type: "choice",
          choices: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label })),
          expect: [],
        },
      });
    const reads = (n: number) => Array.from({ length: n }, (_, i) => ({ field: `f${i}` }));
    expect(issues(withChecks([check({ reads: reads(20) }), choices(20, "l".repeat(100))]))).toBe(
      undefined,
    );
    expect(issues(withChecks([check({ reads: reads(21) })]))).toEqual([
      [[...at, "reads"], "A check reads at most 20 inputs."],
    ]);
    expect(issues(withChecks([choices(21)]))).toEqual([
      [[...at, "answer", "choices"], "A check offers at most 20 choices."],
    ]);
    expect(issues(withChecks([choices(2, "l".repeat(101))]))).toEqual([
      [[...at, "answer", "choices", 0, "label"], "A label is at most 100 characters."],
      [[...at, "answer", "choices", 1, "label"], "A label is at most 100 characters."],
    ]);
    const twice = [
      { document: "quote", role: "signed" },
      { field: "a" },
      { role: "signed", document: "quote" },
    ];
    expect(issues(withChecks([check({ reads: twice })]))).toEqual([
      [[...at, "reads"], "A check reads each input once."],
    ]);
    const stored = withChecks([check({ reads: twice }), choices(21, "l".repeat(101))]);
    expect(ProcessDefinition.safeParse(stored).success).toBe(true);
  });

  it("name each form and each document type once, so 20 checks a place holds", () => {
    const many = (prefix: string) =>
      Array.from({ length: 20 }, (_, i) => check({ id: `${prefix}${i}` }));
    const forms = [
      { form: "f", checks: many("a") },
      { form: "f", checks: many("b") },
    ];
    const types = [
      { type: "t", checks: [] },
      { type: "t", checks: [] },
    ];
    expect(issues({ ...example, forms, documentTypes: types })).toEqual([
      [["forms"], "Each form appears once."],
      [["documentTypes"], "Each document type appears once."],
    ]);
    expect(ProcessDefinition.safeParse({ ...example, forms, documentTypes: types }).success).toBe(
      true,
    );
  });

  it("say where a choice answer misses its expected choices", () => {
    expect(
      issues(
        withChecks([check({ answer: { type: "choice", choices: [{ id: "a", label: "A" }] } })]),
      ),
    ).toEqual([[[...at, "answer", "expect"], "Invalid input: expected array, received undefined"]]);
  });

  it("take at most 20 checks on a requirement, a form, or a document type", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => check({ id: `c${i}` }));
    expect(issues(withChecks(many(20)))).toBeUndefined();
    expect(issues(withChecks(many(21)))).toEqual([
      [["requirements", 0, "checks"], "A requirement takes at most 20 checks."],
    ]);
    expect(issues({ ...example, forms: [{ form: "f", checks: many(21) }] })).toEqual([
      [["forms", 0, "checks"], "A form takes at most 20 checks."],
    ]);
    expect(issues({ ...example, documentTypes: [{ type: "t", checks: many(21) }] })).toEqual([
      [["documentTypes", 0, "checks"], "A document type takes at most 20 checks."],
    ]);
    const stored = {
      ...withChecks([...many(20), check({ id: "long", question: "q".repeat(400) })]),
      forms: [{ form: "f", checks: many(21) }],
    };
    expect(ProcessDefinition.parse(stored)).toEqual(stored);
  });
});
