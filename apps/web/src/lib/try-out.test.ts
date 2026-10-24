import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { factsRead, noneAtStart, startsWith } from "./try-out";

const definition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "legal",
      name: "Legal review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
    },
    {
      id: "report",
      name: "Report",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
      deadlineFrom: { fact: "audit-date", months: 6 },
    },
  ],
  tables: [
    {
      id: "risk",
      name: "Vendor risk",
      inputs: [{ attribute: "vendor-type" }, { attribute: "amount" }],
      output: { name: "Risk" },
      rules: [],
    },
  ],
  milestones: [],
} as unknown as ProcessDefinition;

describe("factsRead (AU-1)", () => {
  it("names each attribute the rules read once, tables first, then each requirement's", () => {
    expect(factsRead(definition)).toEqual(["vendor-type", "amount", "audit-date"]);
  });

  it("names none for rules that read no fact", () => {
    expect(factsRead({ ...definition, requirements: [], tables: [] })).toEqual([]);
  });
});

describe("what a case you start holds (wave 7, authoring B2)", () => {
  it("is what the intake form's fields save to and what has a default", () => {
    const fields = [{ attribute: "item" }, {}, { attribute: "vendor" }];
    const attributes = [
      { slug: "amount", default_value: null },
      { slug: "urgent", default_value: false },
      { slug: "category" },
    ];
    expect([...startsWith(fields, attributes)]).toEqual(["item", "vendor", "urgent"]);
  });

  it("says which facts it has none of, and why", () => {
    expect(noneAtStart(["Amount"], "Equipment loan request")).toBe(
      "A case you start has no Amount: Equipment loan request does not ask for it, and it has no default.",
    );
    expect(noneAtStart(["Amount", "Category"], "Loan")).toBe(
      "A case you start has no Amount or Category: Loan asks for neither, and neither has a default.",
    );
    expect(noneAtStart(["Amount", "Category", "Urgent"], "Loan")).toBe(
      "A case you start has no Amount, Category, or Urgent: Loan asks for none of them, and none has a default.",
    );
  });
});
