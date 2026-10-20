import { describe, expect, it } from "vitest";
import { holdDays, holdScope, holdStanding } from "./legal-holds";

const named = (label: string, readable = true) => ({ id: label, label, readable });

describe("a legal hold in words", () => {
  it("names one of a part, counts several, and joins the parts", () => {
    expect(holdScope({ cases: [named("Case 35")], meetings: [], custodians: [] })).toBe("Case 35");
    expect(
      holdScope({
        cases: [named("Case 35")],
        meetings: [],
        custodians: [named("Rowan Reviewer"), named("Riley Requester")],
      }),
    ).toBe("Case 35 and 2 people");
    expect(
      holdScope({
        cases: [named("Case 35"), named("Case 36")],
        meetings: [named("Risk review")],
        custodians: [named("Rowan Reviewer")],
      }),
    ).toBe("2 cases, Risk review and Rowan Reviewer");
  });

  it("counts what the reader cannot read rather than naming it", () => {
    expect(
      holdScope({ cases: [named("A case you cannot read", false)], meetings: [], custodians: [] }),
    ).toBe("1 case");
  });

  it("says its days, either end open", () => {
    expect(holdDays({ starts_on: "2026-03-01", ends_on: "2026-06-30" })).toBe(
      "1 March 2026 to 30 June 2026",
    );
    expect(holdDays({ starts_on: "2026-03-01", ends_on: null })).toBe("From 1 March 2026");
    expect(holdDays({ starts_on: null, ends_on: "2026-06-30" })).toBe("Until 30 June 2026");
    expect(holdDays({ starts_on: null, ends_on: null })).toBeNull();
  });

  it("says when deletion resumes after a release", () => {
    expect(holdStanding({ state: "in_force", deletion_resumes_at: null })).toBe("In force");
    expect(
      holdStanding({ state: "released", deletion_resumes_at: "2026-11-19T10:00:00.000Z" }),
    ).toBe("Released. Deletion resumes 19 November 2026");
  });
});
