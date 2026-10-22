import { describe, expect, it } from "vitest";
import { restoredSentence } from "./definition-changes.ts";
import { check } from "./fixtures/checks.ts";
import { withRequirement } from "./fixtures/purchase-request.ts";
import { at, caseWith } from "./fixtures/state.ts";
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
