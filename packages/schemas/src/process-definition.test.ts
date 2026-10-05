import { describe, expect, it } from "vitest";
import { ProcessDefinition } from "./process-definition.ts";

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
      "empty test list",
      withRequirement({ appliesWhen: { all: [{ attribute: "amount", is: [] }] } }),
    ],
  ])("rejects the later-phase field %s", (_name, definition) => {
    const result = ProcessDefinition.safeParse(definition);
    expect(result.success).toBe(false);
  });

  it("says in plain words what an empty name, role, attribute, or milestone needs", () => {
    const result = ProcessDefinition.safeParse({
      ...withRequirement({
        name: "",
        assignment: { role: "" },
        appliesWhen: { all: [{ attribute: "", is: [1] }] },
      }),
      stages: [{ id: "s", name: "", requirements: [], completesAt: "" }],
    });
    expect(result.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [["requirements", 0, "name"], "Enter a name."],
      [["requirements", 0, "appliesWhen", "all", 0, "attribute"], "Choose an attribute."],
      [["requirements", 0, "assignment", "role"], "Choose a role."],
      [["stages", 0, "name"], "Enter a name."],
      [["stages", 0, "completesAt"], "Choose a milestone."],
    ]);
  });

  it("names the unknown field in the message", () => {
    const result = ProcessDefinition.safeParse({ ...example, tables: [] });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain("tables");
  });
});
