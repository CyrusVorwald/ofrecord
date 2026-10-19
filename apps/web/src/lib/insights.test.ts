import { describe, expect, it } from "vitest";
import {
  changeReading,
  choicesOf,
  csvOf,
  decisionsOf,
  decodeReading,
  drillOf,
  encodeReading,
  type Insight,
  insightInput,
  isDateSlice,
  markTone,
  pointsOf,
  readReading,
  scaleOf,
} from "./insights";

const insight = (patch: Partial<Insight> = {}): Insight => ({
  measure: "cases",
  subject: "cases",
  chart: "bars",
  slice: { key: "process", name: "Process" },
  segment: { key: "state", name: "State" },
  bucket: null,
  percentiles: [],
  groups: [
    {
      key: "p1",
      name: "Purchase request",
      count: 3,
      segments: [
        { key: "active", name: "Active", count: 2 },
        { key: "approved", name: "Approved", count: 1 },
      ],
      percentiles: [],
      under: [],
      over: 0,
    },
  ],
  segments: [
    { key: "active", name: "Active" },
    { key: "approved", name: "Approved" },
  ],
  lines: [],
  series: [],
  points: [
    {
      id: "a",
      case_id: "a",
      case_number: 1,
      case_title: "=SUM(1)",
      requirement: null,
      groups: ["p1"],
      segment: "active",
      value: null,
      at: "2026-10-01T00:00:00Z",
    },
    {
      id: "b",
      case_id: "b",
      case_number: 2,
      case_title: "B",
      requirement: null,
      groups: ["p1"],
      segment: "approved",
      value: null,
      at: "2026-10-01T00:00:00Z",
    },
  ],
  points_truncated: false,
  total: 3,
  number: 3,
  coverage: {
    counted: 3,
    as_of: null,
    time_zone: "UTC",
    note: "Counted over 3 cases you can read now.",
  },
  note: null,
  as_of: "2026-10-15T00:00:00Z",
  computed_at: "2026-10-15T00:00:00Z",
  query_hash: "q",
  result_hash: "r",
  query_run_id: null,
  ...patch,
});

describe("insights in the browser", () => {
  it("reads a reading from untrusted JSON, dropping what is not one", () => {
    expect(
      readReading({
        measure: "cases",
        slice: "process",
        bucket: "decade",
        percentiles: [50, 33],
        display: "graph",
      }),
    ).toEqual({
      measure: "cases",
      slice: "process",
      percentiles: [50],
      display: "graph",
    });
    expect(readReading({ measure: "nope" })).toBeUndefined();
    expect(readReading(null)).toBeUndefined();
  });

  it("carries a reading in the address and ignores a broken one", () => {
    const reading = {
      measure: "time_to_decide" as const,
      slice: "requirement",
      display: "table" as const,
    };
    expect(decodeReading(encodeReading(reading))).toEqual(reading);
    expect(decodeReading("not base64 json")).toBeUndefined();
    expect(decodeReading(undefined)).toBeUndefined();
  });

  it("builds get-insight's input from the list less its display", () => {
    const input = insightInput(
      "p",
      { final_state: "active", q: "laptop", sort: "created" },
      { sort: "created", direction: "asc", group: "none", columns: ["number"], finished: "all" },
      { measure: "cases", display: "number" },
    );
    expect(input).toEqual({
      project_id: "p",
      final_state: "active",
      q: "laptop",
      measure: "cases",
    });
  });

  it("offers a subject's fields, never the slice as its segment, and none for a burn-up", () => {
    const slices = choicesOf({ measure: "time_to_decide" }, "slice").map((c) => c.key);
    expect(slices).toContain("requirement");
    expect(slices).toContain("decided");
    expect(slices).not.toContain("case");
    const segments = choicesOf({ measure: "time_to_decide" }, "segment").map((c) => c.key);
    expect(segments).not.toContain("requirement");
    expect(segments).not.toContain("decided");
    expect(choicesOf({ measure: "opened_and_decided" }, "slice")).toEqual([]);
    expect(choicesOf({ measure: "returns" }, "segment")).toEqual([]);
    expect(isDateSlice({ measure: "time_to_decide", slice: "decided" })).toBe(true);
    expect(isDateSlice({ measure: "time_to_decide" })).toBe(false);
  });

  it("starts a new measure from its own slice and clears a segment the slice takes", () => {
    expect(
      changeReading({ measure: "cases", slice: "state", display: "table" }, { measure: "returns" }),
    ).toEqual({
      measure: "returns",
      display: "table",
    });
    expect(changeReading({ measure: "requirements" }, { slice: "timeliness" })).toEqual({
      measure: "requirements",
      slice: "timeliness",
    });
  });

  it("drills with each field's own condition, and lists a mark's rows", () => {
    expect(drillOf(insight(), { group: "p1" })).toEqual({
      field: "process",
      op: "any_of",
      value: ["p1"],
    });
    expect(drillOf(insight(), { group: "p1", segment: "active" })).toEqual({
      and: [
        { field: "process", op: "any_of", value: ["p1"] },
        { field: "state", op: "any_of", value: ["active"] },
      ],
    });
    expect(drillOf(insight({ bucket: "week" }), { group: "2026-10-12" })).toBeNull();
    expect(drillOf(insight(), { group: "" })).toBeNull();
    expect(pointsOf(insight(), { group: "p1", segment: "approved" }).map((p) => p.id)).toEqual([
      "b",
    ]);
  });

  it("writes a spreadsheet file with a column per segment, the coverage last, formulas defused", () => {
    expect(
      csvOf(
        insight({
          groups: [{ ...(insight().groups[0] as Insight["groups"][number]), name: "=cmd" }],
        }),
      ),
    ).toBe(
      "Process,Count,Active,Approved\r\n'=cmd,3,2,1\r\nCounted over 3 cases you can read now.\r\n",
    );
  });

  it("reads the decisions on the list's cases that a drill keeps", () => {
    const drill = { field: "requirement", op: "any_of" as const, value: ["budget"] };
    expect(decisionsOf(undefined, drill)).toEqual(drill);
    expect(decisionsOf({ field: "state", op: "any_of", value: ["active"] }, drill)).toEqual({
      and: [
        {
          field: "case",
          op: "matches",
          value: { field: "state", op: "any_of", value: ["active"] },
        },
        drill,
      ],
    });
  });

  it("colours a meaning the same everywhere, and other segments by order", () => {
    expect(markTone("timeliness", "overdue", 4)).toBe("destructive");
    expect(markTone("evidence", "opened", 0)).toBe("success");
    expect(markTone("state", "active", 1)).toBe("chart-2");
    expect(markTone(null, "", 6)).toBe("chart-2");
  });

  it("rounds an axis to 1, 2, or 5 times a power of ten", () => {
    expect(scaleOf(14.9)).toEqual({ max: 15, ticks: [0, 5, 10, 15] });
    expect(scaleOf(0)).toEqual({ max: 1, ticks: [0, 1] });
    expect(scaleOf(120)).toEqual({ max: 150, ticks: [0, 50, 100, 150] });
  });
});
