import { describe, expect, it } from "vitest";
import { holdScopeProblems } from "./hold-scope.ts";

const none = { whole_organization: false, case_ids: [], meeting_ids: [], custodian_actor_ids: [] };

describe("what a legal hold must name", () => {
  it("asks for one case, meeting, or person, or the whole organization, never both", () => {
    expect(holdScopeProblems(none)).toEqual([
      {
        path: "case_ids",
        message: "Choose at least one case, meeting, or person, or words, to hold.",
      },
    ]);
    expect(holdScopeProblems({ ...none, meeting_ids: ["m"] })).toEqual([]);
    // Words alone are enough: a standing query across the Organization.
    expect(holdScopeProblems({ ...none, search_terms: "zebra" })).toEqual([]);
    expect(holdScopeProblems({ ...none, search_terms: "  " })).toHaveLength(1);
    expect(holdScopeProblems({ ...none, whole_organization: true })).toEqual([]);
    expect(holdScopeProblems({ ...none, whole_organization: true, case_ids: ["c"] })).toEqual([
      {
        path: "whole_organization",
        message: "A hold on the whole organization names no cases, meetings, or people.",
      },
    ]);
  });

  it("keeps the material's days in order, either end open", () => {
    const one = { ...none, case_ids: ["c"] };
    expect(holdScopeProblems({ ...one, starts_on: "2026-02-01", ends_on: "2026-01-01" })).toEqual([
      { path: "ends_on", message: "The last day is on or after the first." },
    ]);
    expect(holdScopeProblems({ ...one, starts_on: "2026-01-01", ends_on: null })).toEqual([]);
  });
});
