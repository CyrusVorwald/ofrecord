import { describe, expect, it } from "vitest";
import { consequenceOf, sameConsequence } from "./decide-body";

const body = { requirement_id: "budget", outcome: "Return" };

describe("a decision's consequence", () => {
  it("leaves out the reason's words, which change nothing a dry run reports", () => {
    expect(consequenceOf({ ...body, rationale: "Wrong desks." })).toEqual(body);
    expect(sameConsequence(body, { ...body, rationale: "Wrong desks." })).toBe(true);
  });

  it("counts an ask in the reviewer's own words by its presence, not its words", () => {
    const own = (text: string) => ({
      ...body,
      asks: [{ about: { other: true as const }, origin: "named" as const, text }],
    });
    expect(sameConsequence(own("Sign it."), own("Sign it, please."))).toBe(true);
    expect(sameConsequence(body, own("Sign it."))).toBe(false);
  });

  it("differs by the Outcome, the asks about something, and the condition", () => {
    const ask = { about: { field: "vendor" }, origin: "named" as const };
    expect(sameConsequence(body, { ...body, outcome: "Reject" })).toBe(false);
    expect(sameConsequence(body, { ...body, asks: [ask] })).toBe(false);
    expect(sameConsequence(body, { ...body, condition_text: "Under 5,000." })).toBe(false);
  });

  it("answers no press for a body never asked for", () => {
    expect(sameConsequence(null, body)).toBe(false);
  });
});
