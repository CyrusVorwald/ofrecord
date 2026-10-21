import { describe, expect, it } from "vitest";
import { holdDays, holdScope, holdStanding, stillProtects } from "./legal-holds";

const named = (label: string, readable = true) => ({ id: label, label, readable });

describe("a legal hold in words", () => {
  it("names one of a part, counts several, and joins the parts", () => {
    expect(
      holdScope({
        whole_organization: false,
        cases: [named("Case 35")],
        meetings: [],
        custodians: [],
      }),
    ).toBe("Case 35");
    expect(
      holdScope({
        whole_organization: false,
        cases: [named("Case 35")],
        meetings: [],
        custodians: [named("Rowan Reviewer"), named("Riley Requester")],
      }),
    ).toBe("Case 35 and 2 people");
    expect(
      holdScope({
        whole_organization: false,
        cases: [named("Case 35"), named("Case 36")],
        meetings: [named("Risk review")],
        custodians: [named("Rowan Reviewer")],
      }),
    ).toBe("2 cases, Risk review and Rowan Reviewer");
  });

  it("says a hold's words, alone or with what it names", () => {
    const none = { whole_organization: false, cases: [], meetings: [], custodians: [] };
    expect(holdScope({ ...none, search_terms: "zebra crossing" })).toBe(
      "Anything with the words zebra crossing",
    );
    expect(holdScope({ ...none, cases: [named("Case 35")], search_terms: "zebra" })).toBe(
      "Case 35, with the words zebra",
    );
  });

  it("says a whole-organization hold as such", () => {
    expect(holdScope({ whole_organization: true, cases: [], meetings: [], custodians: [] })).toBe(
      "The whole organization",
    );
  });

  it("counts what the reader cannot read rather than naming it", () => {
    expect(
      holdScope({
        whole_organization: false,
        cases: [named("A case you cannot read", false)],
        meetings: [],
        custodians: [],
      }),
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
    const released = { state: "released" as const, protection_ended_at: null };
    expect(
      holdStanding({ state: "in_force", protection_ended_at: null, deletion_resumes_at: null }),
    ).toBe("In force");
    expect(holdStanding({ ...released, deletion_resumes_at: "2026-11-19T10:00:00.000Z" })).toBe(
      "Released. Deletion resumes 19 November 2026",
    );
    expect(
      holdStanding({
        ...released,
        protection_ended_at: "2026-10-22T10:00:00.000Z",
        deletion_resumes_at: "2026-10-22T10:00:00.000Z",
      }),
    ).toBe("Released. Protection ended 22 October 2026");
  });

  it("still protects a released hold until its day, and never once ended", () => {
    const now = new Date("2026-10-20T10:00:00Z");
    expect(
      stillProtects(
        {
          state: "released",
          protection_ended_at: null,
          deletion_resumes_at: "2026-11-19T10:00:00Z",
        },
        now,
      ),
    ).toBe(true);
    expect(
      stillProtects(
        {
          state: "released",
          protection_ended_at: null,
          deletion_resumes_at: "2026-10-19T10:00:00Z",
        },
        now,
      ),
    ).toBe(false);
    expect(
      stillProtects(
        {
          state: "released",
          protection_ended_at: "2026-10-19T10:00:00Z",
          deletion_resumes_at: "2026-10-21T10:00:00Z",
        },
        now,
      ),
    ).toBe(false);
    expect(
      stillProtects(
        { state: "in_force", protection_ended_at: null, deletion_resumes_at: null },
        now,
      ),
    ).toBe(false);
  });
});
