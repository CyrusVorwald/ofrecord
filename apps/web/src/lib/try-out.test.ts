import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { factsRead } from "./try-out";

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
