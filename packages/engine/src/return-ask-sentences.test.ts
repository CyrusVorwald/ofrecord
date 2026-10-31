import { describe, expect, it } from "vitest";
import { askStandingSentence, askTally, askText, returnedLead } from "./return-ask-sentences.ts";

describe("how a return's asks read", () => {
  it("words each ask from its template", () => {
    expect(askText({ document: "Quote", bound: true })).toBe("Replace the quote.");
    expect(askText({ document: "Quote", bound: false })).toBe("Add the quote.");
    expect(askText({ document: "NDA", bound: false })).toBe("Add the NDA.");
    expect(askText({ document: "W-9", bound: false })).toBe("Add the W-9.");
    expect(askText({ field: "Vendor name", filled: true })).toBe("Change Vendor name.");
    expect(askText({ field: "Tax ID", filled: false })).toBe("Fill in Tax ID.");
    expect(askText({ field: "Is the vendor new?", filled: true })).toBe(
      "Answer again: Is the vendor new?",
    );
    expect(askText({ field: "Is the vendor new?", filled: false })).toBe(
      "Answer: Is the vendor new?",
    );
    expect(askText({ field: "Vendor name.", filled: true })).toBe("Change Vendor name.");
    expect(askText({ field: "Tax ID.", filled: false })).toBe("Fill in Tax ID.");
    expect(askText({ check: "Vendor on quote", advice: "Name the vendor on the quote." })).toBe(
      "Name the vendor on the quote.",
    );
    expect(askText({ check: "Vendor on quote" })).toBe("Fix: Vendor on quote.");
    expect(askText({ check: "Vendor on quote", advice: "" })).toBe("Fix: Vendor on quote.");
    // A Check named as a question takes no stop after it (final review EMA-X2).
    expect(askText({ check: "Is the quote signed?" })).toBe("Fix: Is the quote signed?");
  });

  it("leads with who sent it back and how many things they asked for", () => {
    expect(returnedLead("Ada Approver", false, 3)).toBe(
      "Ada Approver sent this back and asked for 3 things.",
    );
    expect(returnedLead("Ada Approver", true, 1)).toBe("You sent this back and asked for 1 thing.");
  });

  it("says where each ask stands, the ask as written", () => {
    const ask = "Replace the quote.";
    expect(askStandingSentence("done", ask)).toBe("Done: Replace the quote.");
    expect(askStandingSentence("to_do", ask)).toBe("Still to do: Replace the quote.");
    expect(askStandingSentence("doubt", ask)).toBe(
      "This may not answer what the reviewer asked: Replace the quote.",
    );
    expect(askStandingSentence("judge", "Sign it")).toBe("For the reviewer to judge: Sign it");
  });

  it("tallies what was done, and one ask on its own, to the reviewer who returned it", () => {
    expect(askTally("Ada Approver", true, 3, 3)).toBe("All 3 things you asked for were done.");
    expect(askTally("Ada Approver", true, 1, 3)).toBe("1 of 3 things you asked for were done.");
    expect(askTally("Ada Approver", true, 0, 2)).toBe("0 of 2 things you asked for were done.");
    expect(askTally("Ada Approver", true, 1, 1)).toBe("The thing you asked for was done.");
    expect(askTally("Ada Approver", true, 0, 1)).toBe("The thing you asked for was not done.");
  });

  it("names the reviewer to anyone else", () => {
    expect(askTally("Ada Approver", false, 1, 3)).toBe(
      "1 of 3 things Ada Approver asked for were done.",
    );
    expect(askTally("Ada Approver", false, 2, 2)).toBe(
      "All 2 things Ada Approver asked for were done.",
    );
    expect(askTally("Ada Approver", false, 0, 1)).toBe(
      "The thing Ada Approver asked for was not done.",
    );
    expect(askTally("Ada Approver", false, 1, 1)).toBe(
      "The thing Ada Approver asked for was done.",
    );
  });
});
