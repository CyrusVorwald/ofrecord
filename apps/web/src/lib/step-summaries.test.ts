import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  checksSummary,
  decidersSummary,
  descriptionSummary,
  documentsSummary,
  escalationSummary,
  orderSummary,
  policySummary,
  type StepNames,
  whenNeededSummary,
  whenSummary,
} from "./step-summaries";

const names: StepNames = {
  parts: { documents: "Quote", budget: "Budget review", reviewed: "Reviewed" },
  milestones: { reviewed: "Reviewed" },
  stages: {},
  policies: { proc: "Procurement policy" },
  types: { quote: "Quote" },
  forms: { vq: "Vendor questionnaire" },
};
const step: Requirement = {
  id: "legal",
  name: "Legal review",
  kind: "review",
  satisfiedBy: { any: true },
  assignment: { role: "Legal" },
};

describe("a folded row's summary (authoring A15)", () => {
  it("says the default plainly", () => {
    expect(whenSummary(step)).toBe("Always");
    expect(orderSummary(step, undefined, names)).toBe("No stage · at the start");
    expect(decidersSummary(step, names)).toBe("1 decision");
    expect(documentsSummary(step, names)).toBe("None");
    expect(policySummary(step, names)).toBe("None");
    expect(escalationSummary(step)).toBe("None");
    expect(whenNeededSummary(step)).toBe("On every case it applies to");
    expect(checksSummary(step)).toBe("None");
    expect(descriptionSummary(step)).toBe("None");
  });

  it("names a value that is not the default", () => {
    const set: Requirement = {
      ...step,
      appliesWhen: {
        all: [{ attribute: "amount", is: [">=", 25000] }],
      } as Requirement["appliesWhen"],
      dependsOn: ["documents", "budget"],
      satisfiedBy: { atLeast: 2 },
      distinctFromSubmitter: true,
      distinctFrom: ["budget"],
      enforcement: "mandatory",
      requires: { documents: [{ type: "quote" }], forms: ["vq"] },
      cites: ["proc"],
      escalation: { to: { role: "Finance" }, afterHours: 4 } as Requirement["escalation"],
      fallback: { role: "Finance" },
      discretionary: true,
      plannableBy: ["Finance"],
      description: "x".repeat(70),
    };
    // Before the check answers, that a condition decides; then the condition, in the engine's words.
    expect(whenSummary(set)).toBe("Only when its condition holds");
    expect(
      whenSummary(
        set,
        "Legal review applies when Amount is at least 25,000, under Procurement policy.",
      ),
    ).toBe("When Amount is at least 25,000");
    expect(orderSummary({ ...set, dependsOn: ["reviewed"] }, "Review", names)).toBe(
      "Review · after the Reviewed milestone",
    );
    expect(decidersSummary({ ...set, enforcement: "strict" }, names)).toMatch(/ · strict$/);
    expect(orderSummary(set, "Review", names)).toBe("Review · after Quote and Budget review");
    expect(decidersSummary(set, names)).toBe(
      "2 decisions · not by the submitter · not by whoever decided Budget review · mandatory",
    );
    expect(documentsSummary(set, names)).toBe("Quote and Vendor questionnaire");
    expect(policySummary(set, names)).toBe("Procurement policy");
    expect(escalationSummary(set)).toBe("Escalates when overdue · a fallback is named");
    expect(whenNeededSummary(set)).toBe("Added only when needed, also by Finance");
    expect(descriptionSummary(set)).toBe(`${"x".repeat(59)}…`);
  });
});
