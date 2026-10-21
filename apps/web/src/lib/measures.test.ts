import { describe, expect, it } from "vitest";
import { measureRows, type Window } from "./measures";

const empty: Window = {
  from: "2026-08-20T00:00:00.000Z",
  to: "2026-09-17T00:00:00.000Z",
  judgements: 0,
  hours_to_decide: { median: null, p90: null },
  cases_judged: 0,
  cases_returned: 0,
  returned_share: null,
  naming_evidence: 0,
  opened_evidence: 0,
  opened_evidence_share: null,
  citing_page: 0,
  drafts: { sent_as_is: 0, edited: 0, discarded: 0, hours_to_resolve: { median: null, p90: null } },
};

describe("measure rows", () => {
  it("says each figure with the count behind a share, and the change with its own minus sign", () => {
    const before = {
      ...empty,
      judgements: 9,
      hours_to_decide: { median: 31, p90: 70.5 },
      cases_judged: 5,
      cases_returned: 2,
      returned_share: 0.4,
    };
    const after = {
      ...empty,
      judgements: 12,
      hours_to_decide: { median: 24.6, p90: 52 },
      cases_judged: 20,
      cases_returned: 2,
      returned_share: 0.1,
    };
    const rows = measureRows(after, before);
    expect(rows.slice(0, 4)).toEqual([
      {
        label: "Review and approval decisions",
        after: "12",
        before: "9",
        change: "+3",
        insight: "decisions",
      },
      {
        label: "Hours to decide, median",
        after: "24.6 h",
        before: "31 h",
        change: "−6.4 h",
        insight: "time_to_decide",
      },
      {
        label: "Hours to decide, 90th",
        after: "52 h",
        before: "70.5 h",
        change: "−18.5 h",
        insight: "time_to_decide",
      },
      {
        label: "Cases returned",
        after: "10% · 2 of 20 cases",
        before: "40% · 2 of 5 cases",
        change: "−30 points",
        insight: "returns",
      },
    ]);
    expect(rows.map((r) => r.label).slice(6, 9)).toEqual([
      "Drafts sent as is",
      "Drafts edited",
      "Drafts discarded",
    ]);
  });

  it("says a window had nothing to measure, and leaves the change empty", () => {
    const rows = measureRows({ ...empty, hours_to_decide: { median: 4, p90: 6 } }, empty);
    expect(rows[1]).toEqual({
      label: "Hours to decide, median",
      after: "4 h",
      before: "No decisions in this window",
      change: "",
      insight: "time_to_decide",
    });
    expect(rows[3]?.before).toBe("No cases in this window");
    expect(rows[0]?.change).toBe("0");
  });
});
