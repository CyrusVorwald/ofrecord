import { describe, expect, it } from "vitest";
import { isJudgement, judgementKinds, requirementKinds, slugWords } from "./lists.ts";

describe("the judgements", () => {
  it("are a review and an approval, among the kinds a Requirement may be", () => {
    expect(judgementKinds).toEqual(["review", "approval"]);
    for (const kind of judgementKinds) expect(requirementKinds).toContain(kind);
  });

  it("tell a judgement from an action, and from text that names no kind", () => {
    expect(requirementKinds.filter(isJudgement)).toEqual(["review", "approval"]);
    expect(isJudgement("Review")).toBe(false);
    expect(isJudgement("")).toBe(false);
  });
});

describe("a slug as words", () => {
  it("says each dash as a space", () => {
    expect(slugWords("claude-code")).toBe("claude code");
  });
});
