import { describe, expect, it } from "vitest";
import { restoredSentence } from "./definition-changes.ts";
import { check } from "./fixtures/checks.ts";
import { purchaseRequest, withRequirement } from "./fixtures/purchase-request.ts";
import { at, caseWith } from "./fixtures/state.ts";
import { replay } from "./replay.ts";
import { tryOut } from "./try-out.ts";

describe("tryOut (wave 7, AU-1)", () => {
  it("says which requirements apply and why, whom each asks, and the milestones", () => {
    const out = tryOut(caseWith({ facts: { amount: 30000 } }), at(1));
    const legal = out.requirements.find((r) => r.id === "legal");
    expect(legal?.applies).toBe(true);
    expect(legal?.why).toBe(
      "Legal review applies when Amount is at least 25,000, under Procurement policy. Amount is 30,000.",
    );
    expect(out.requirements.find((r) => r.id === "documents")?.asked).toEqual(["ana"]);
    expect(out.milestones.map((m) => m.name)).toEqual(["Reviewed", "Approved"]);
    expect(out.summary).toBe("4 of 4 requirements apply. Nothing was saved or sent.");
  });

  it("says a requirement does not apply, with the facts that kept it out", () => {
    const out = tryOut(caseWith({ facts: { amount: 900 } }), at(1));
    const legal = out.requirements.find((r) => r.id === "legal");
    expect(legal).toMatchObject({ applies: false, explanation: null, asked: [] });
    expect(legal?.why).toBe(
      "Legal review does not apply because Amount is 900. It applies only when Amount is at least 25,000.",
    );
    expect(out.summary).toBe("3 of 4 requirements apply. Nothing was saved or sent.");
  });

  it("names each check as one that would run, never running it", () => {
    const definition = withRequirement("budget", { checks: [check("vendor", "Vendor named")] });
    expect(tryOut(caseWith({ definition }), at(1)).checks).toEqual(["Vendor named would run."]);
  });
});

describe("restoredSentence (wave 7, AU-3)", () => {
  it("opens a restored version's changes", () => {
    expect(restoredSentence(2)).toBe("Restored from version 2.");
  });
});

describe("replay (wave 7, AU-1, backlog row 53)", () => {
  const lower = withRequirement("legal", {
    appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 10000 }] }] },
  });
  const run = (amount: number, number: number, definition = lower) => ({
    id: `c${number}`,
    number,
    before: caseWith({ facts: { amount } }),
    after: caseWith({ facts: { amount }, definition }),
    at: at(2),
  });

  it("says which closed cases a lowered threshold would also have caught, by number", () => {
    const out = replay([run(12000, 1), run(15000, 2), run(500, 3), run(30000, 4)]);
    expect(out.changes).toEqual([
      {
        requirementId: "legal",
        kind: "added",
        caseNumbers: [1, 2],
        sentence: "2 of 4 cases would also have needed Legal review.",
      },
    ]);
    expect(out.summary).toBe(
      "Over the last 4 closed cases, this draft would have differed in 2 cases. Nothing was saved or sent.",
    );
  });

  it("says a requirement the draft drops would no longer have been needed", () => {
    const without = { ...lower, requirements: lower.requirements.filter((r) => r.id !== "legal") };
    const out = replay([run(30000, 7, without)]);
    expect(out.changes.map((c) => c.sentence)).toContain(
      "1 of 1 case would no longer have needed Legal review.",
    );
  });

  it("says nothing changed, and that there is nothing to replay", () => {
    expect(replay([run(30000, 1, purchaseRequest)]).summary).toBe(
      "Over the last 1 closed case, this draft would have changed nothing. Nothing was saved or sent.",
    );
    expect(replay([]).summary).toBe("This process has no closed case to replay.");
  });
});
