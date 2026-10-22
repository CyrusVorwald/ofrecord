import { describe, expect, it } from "vitest";
import { reviewedInput, sameReviewedInput } from "./draft-input.ts";

describe("what the person reviewed of a Draft's input", () => {
  const drafted = { case_id: "c", outcome: "Approve", rationale: "Fine.", expected_version: 3 };

  it("leaves out the case's version and nothing else", () => {
    expect(reviewedInput(drafted)).toEqual({
      case_id: "c",
      outcome: "Approve",
      rationale: "Fine.",
    });
  });

  it("holds an input sent without its version, in any member order, the same as the Draft's", () => {
    expect(
      sameReviewedInput(drafted, { rationale: "Fine.", outcome: "Approve", case_id: "c" }),
    ).toBe(true);
    expect(sameReviewedInput(drafted, { ...drafted, expected_version: 4 })).toBe(true);
  });

  it("tells any other change apart, nested ones and a field left out included", () => {
    expect(sameReviewedInput(drafted, { ...drafted, rationale: "Fine by me." })).toBe(false);
    expect(sameReviewedInput(drafted, { case_id: "c", outcome: "Approve" })).toBe(false);
    expect(sameReviewedInput({ asks: [{ kind: "file" }] }, { asks: [{ kind: "check" }] })).toBe(
      false,
    );
    expect(sameReviewedInput({ asks: [1, 2] }, { asks: [2, 1] })).toBe(false);
    expect(sameReviewedInput({ a: [] }, { a: {} })).toBe(false);
  });
});
