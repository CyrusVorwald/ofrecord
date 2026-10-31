import { describe, expect, it } from "vitest";
import { caseStateChange, inboxReason } from "./notices.ts";

describe("the inbox line of a requirement no one can act on", () => {
  it("is said in the Case page's words, with why", () => {
    expect(
      inboxReason("no_one_able", {
        requirement: "Site visit",
        what: "No one holds the Program officer role.",
      }),
    ).toBe("No one is currently able to act on Site visit. No one holds the Program officer role.");
  });
});

describe("how a matching Case's state changed", () => {
  it("says an ending with its state and a reopening, and nothing else", () => {
    expect(caseStateChange({ kind: "ended", state: "approved" })).toBe("Ended as approved");
    expect(caseStateChange({ kind: "case_reopened" })).toBe("Reopened");
    expect(caseStateChange({ kind: "ended" })).toBeNull();
    expect(caseStateChange({ kind: "decide" })).toBeNull();
  });
});
