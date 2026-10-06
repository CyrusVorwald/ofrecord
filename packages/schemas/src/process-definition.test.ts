import { describe, expect, it } from "vitest";
import { NewProcessDefinition, ProcessDefinition, Requirement } from "./process-definition.ts";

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

  it("rejects a definition without an intake form", () => {
    const { intake: _intake, ...rest } = example;
    expect(ProcessDefinition.safeParse(rest).success).toBe(false);
  });

  it.each([
    ["tables", { ...example, tables: [] }],
    ["escalation", withRequirement({ escalation: { afterHours: 1, to: { role: "x" } } })],
    ["plannableBy", withRequirement({ plannableBy: ["Admin"] })],
    ["requires.forms", withRequirement({ requires: { forms: ["x"] } })],
    ["eachOffice", withRequirement({ satisfiedBy: { eachOffice: true } })],
    ["offices", withRequirement({ assignment: { offices: ["x"] } })],
    ["partyAttribute", withRequirement({ assignment: { partyAttribute: "owner" } })],
    ["table", withRequirement({ assignment: { table: "t" } })],
    ["agent", withRequirement({ assignment: { agent: "bot" } })],
    ["vetoes", withRequirement({ outcomes: [{ name: "Veto", effect: "vetoes" }] })],
    ["strict", withRequirement({ enforcement: "strict" })],
    ["any applicability", withRequirement({ appliesWhen: { any: [] } })],
    [
      "ranges",
      withRequirement({
        appliesWhen: { all: [{ attribute: "amount", is: [{ from: 1, to: 2 }] }] },
      }),
    ],
    [
      "date literals",
      withRequirement({
        appliesWhen: { all: [{ attribute: "when", is: [{ date: "2024-01-01" }] }] },
      }),
    ],
    [
      "an empty test list",
      withRequirement({ appliesWhen: { all: [{ attribute: "amount", is: [] }] } }),
    ],
    ["a count of 0", withRequirement({ satisfiedBy: { atLeast: 0 } })],
    ["all that is not true", withRequirement({ satisfiedBy: { all: false } })],
    ["a deadline of 0 hours", withRequirement({ deadlineHours: 0 })],
    ["an empty outcome list", withRequirement({ outcomes: [] })],
    ["an impact effect not offered", { ...example, impact: { onFactChange: "drop" } }],
    ["an unknown impact trigger", { ...example, impact: { extra: "keep" } }],
    [
      "an unknown impact trigger on a requirement",
      { ...example, impact: { perRequirement: { documents: { extra: "keep" } } } },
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
      [["requirements", 0, "name"], "Enter a name."],
      [["requirements", 0, "appliesWhen", "all", 0, "attribute"], "Choose an attribute."],
      [["requirements", 0, "assignment", "role"], "Choose a role."],
      [["requirements", 0, "deadlineHours"], "A deadline is a number of hours above 0."],
      [["stages", 0, "name"], "Enter a name."],
      [["stages", 0, "completesAt"], "Choose a milestone."],
      [["milestones", 0, "name"], "Enter a name."],
    ]);
    const unassigned = ProcessDefinition.safeParse(withRequirement({ assignment: {} }));
    expect(unassigned.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["requirements", 0, "assignment"], "Choose a role."],
    ]);
    const blank = ProcessDefinition.safeParse(withRequirement({ assignment: { members: [""] } }));
    expect(blank.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["requirements", 0, "assignment", "members", 0], "Enter a member's email."],
    ]);
  });
});

describe("a definition's names as an author gives them", () => {
  const issues = (definition: unknown) =>
    NewProcessDefinition.safeParse(definition).error?.issues.map((i) => [i.path, i.message]);

  it("are trimmed, not blank, and at most 200 characters", () => {
    expect(issues({ ...example, name: "   " })).toEqual([[["name"], "Enter a name."]]);
    const requirements = example.requirements.map((r, i) =>
      i ? r : { ...r, name: "n".repeat(201) },
    );
    expect(issues({ ...example, requirements })).toEqual([
      [["requirements", 0, "name"], "A name is at most 200 characters."],
    ]);
    const stages = [{ ...example.stages[0], name: "  " }];
    expect(issues({ ...example, stages })).toEqual([[["stages", 0, "name"], "Enter a name."]]);
    const milestones = example.milestones.map((m, i) => (i ? m : { ...m, name: "a\nb" }));
    expect(issues({ ...example, milestones })).toEqual([
      [["milestones", 0, "name"], "A name cannot hold tabs or line breaks."],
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
