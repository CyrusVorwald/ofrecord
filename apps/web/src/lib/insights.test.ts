import { CSV_BOM } from "@ofrecord/schemas/csv";
import { builtInField } from "@ofrecord/schemas/query";
import { describe, expect, it, vi } from "vitest";
import { listDefaults, listInput, validateCasesSearch } from "./case-list";
import {
  changeReading,
  choicesOf,
  csvOf,
  decodeReading,
  drillOf,
  drillWords,
  encodeReading,
  firstReading,
  type Insight,
  insightInput,
  isDateSlice,
  logScaleOf,
  markTone,
  measureChoices,
  pointsOf,
  readReading,
  type SemanticTones,
  saveInsightCsv,
  scaleOf,
  searchCondition,
  withListCases,
} from "./insights";
import { saveText } from "./save-file";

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

vi.mock("./save-file", () => ({ saveText: vi.fn() }));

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

  it("keeps the stages of time in stage only, and opens it on the stage offered (CMP-9)", () => {
    expect(readReading({ measure: "time_in_stage", stages: ["review", "review", 4] })).toEqual({
      measure: "time_in_stage",
      stages: ["review"],
    });
    expect(readReading({ measure: "time_open", stages: ["review"] })).toEqual({
      measure: "time_open",
    });
    const reading = { measure: "time_to_decide" as const, display: "table" as const };
    expect(changeReading(reading, { measure: "time_in_stage", stages: ["review"] })).toEqual({
      measure: "time_in_stage",
      display: "table",
      stages: ["review"],
    });
    const staged = { measure: "time_in_stage" as const, stages: ["review"] };
    expect(changeReading(staged, { stages: ["review", "decision"] }).stages).toEqual([
      "review",
      "decision",
    ]);
    // Unticking the last one leaves none, which the pane says to choose.
    expect(changeReading(staged, { stages: [] })).toEqual({ measure: "time_in_stage" });
    expect(decodeReading(encodeReading(staged))).toEqual(staged);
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

  it("opens on cases by stage, offers the measures in plain groups, and keeps specialist slices under More (RL-11)", () => {
    expect(firstReading).toEqual({ measure: "cases", slice: "stage" });
    const groups = measureChoices("cases").map((c) => c.group);
    expect([...new Set(groups)]).toEqual([
      "Counts",
      "Speed",
      "Outcomes",
      "Over time",
      "Quality checks",
    ]);
    // A measure with nothing to read yet is offered only while shown.
    expect(measureChoices("cases").map((c) => c.key)).not.toContain("sampled_disagreed");
    expect(measureChoices("sampled_disagreed").map((c) => c.key)).toContain("sampled_disagreed");
    // What the deployment never makes is not offered (review N8).
    const plain = measureChoices("cases", { drafts: false, agents: false }).map((c) => c.key);
    expect(plain).not.toContain("draft_outcomes");
    expect(plain).not.toContain("decided_by_agent");
    const slices = choicesOf({ measure: "cases" }, "slice");
    expect(slices.find((c) => c.key === "waiting_on")).toEqual({
      key: "waiting_on",
      name: "Waiting on",
    });
    expect(slices.find((c) => c.key === "process_version")?.group).toBe("More");
    expect(slices.findIndex((c) => c.group === "More")).toBeGreaterThan(
      slices.findIndex((c) => c.key === "waiting_on"),
    );
  });

  it("reads the list's insight without the bar pressed, which narrows the list alone (RL-11)", () => {
    const drill = { field: "stage", op: "any_of" as const, value: ["review"] };
    const read = insightInput("p", { final_state: "active", drill }, listDefaults, {
      measure: "cases",
      slice: "stage",
    });
    expect(read).not.toHaveProperty("filter");
    expect(listInput("p", { drill })).toMatchObject({ filter: drill });
  });

  it("names a drill's chip from its condition alone, so no address can make it say another (review S3)", () => {
    const stage = builtInField("cases", "stage");
    const named = (v: string) => ({ review: "Review", overdue: "Overdue" })[v] ?? v;
    const fieldOf = (key: string) => builtInField("cases", key);
    expect(drillWords({ field: "stage", op: "any_of", value: ["review"] }, fieldOf, named)).toBe(
      "Stage is Review",
    );
    expect(stage?.many).toBe(true);
    expect(
      drillWords({ field: "state", op: "any_of", value: ["approved"] }, fieldOf, (v) =>
        v === "approved" ? "Approved" : v,
      ),
    ).toBe("State is Approved");
    // Only a bar's own shape is a drill: a `not`, an `or`, an `and`, several values, or anything
    // beside the condition is dropped, so a link cannot make the chip say other than the list (R2-3).
    const review = { field: "stage", op: "any_of", value: ["review"] };
    for (const drill of [
      { not: review },
      { or: [review, { field: "state", op: "any_of", value: ["active"] }] },
      { and: [review] },
      { field: "stage", op: "none_of", value: ["review"] },
      { field: "stage", op: "any_of", value: ["review", "decision"] },
      { label: "Stage: Review", filter: review },
    ])
      expect(validateCasesSearch({ drill }).drill, JSON.stringify(drill)).toBeUndefined();
    expect(validateCasesSearch({ drill: review }).drill).toEqual(review);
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
          groups: [{ ...(insight().groups[0] as Insight["groups"][number]), name: "＝cmd" }],
        }),
      ),
    ).toBe(
      `${CSV_BOM}Process,Count,Active,Approved\r\n'＝cmd,3,2,1\r\nCounted over 3 cases you can read now.\r\n`,
    );
  });

  it("reads the decisions on the list's cases that a drill keeps", () => {
    const drill = { field: "requirement", op: "any_of" as const, value: ["budget"] };
    expect(withListCases(undefined, drill)).toEqual(drill);
    expect(withListCases({ field: "state", op: "any_of", value: ["active"] }, drill)).toEqual({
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

  it("is held by the typecheck to a tone for every value whose colour means something (A-14)", () => {
    // @ts-expect-error: not_returned, a value the schemas list, has no tone.
    const lacking: SemanticTones["returned"] = { returned: "warning" };
    expect(lacking).toEqual({ returned: "warning" });
  });

  it("rounds an axis to 1, 2, or 5 times a power of ten", () => {
    expect(scaleOf(14.9)).toMatchObject({ max: 15, ticks: [0, 5, 10, 15] });
    expect(scaleOf(0)).toMatchObject({ max: 1, ticks: [0, 1] });
    expect(scaleOf(120)).toMatchObject({ max: 150, ticks: [0, 50, 100, 150] });
  });

  it("puts hours on a log axis from a tenth of an hour, ten times each tick", () => {
    const scale = logScaleOf(42);
    expect(scale.ticks).toEqual([0.1, 1, 10, 100]);
    expect(scale.at(0)).toBe(0);
    expect(scale.at(0.1)).toBe(0);
    expect(scale.at(1)).toBeCloseTo(1 / 3);
    expect(scale.at(100)).toBe(1);
    expect(logScaleOf(0).ticks).toEqual([0.1, 1]);
    expect(scaleOf(10).at(5)).toBe(0.5);
  });

  it("keeps a reading's log scale through a new measure, and reads it from a link", () => {
    expect(
      changeReading({ measure: "time_to_decide", log: true }, { measure: "time_open" }),
    ).toEqual({
      measure: "time_open",
      log: true,
    });
    expect(readReading({ measure: "time_open", log: "yes" })).toEqual({ measure: "time_open" });
    expect(
      insightInput(
        "p",
        {},
        { sort: "created", direction: "asc", group: "none", columns: [], finished: "all" },
        { measure: "time_open", log: true },
      ),
    ).toEqual({ project_id: "p", measure: "time_open" });
  });

  it("carries the list's search into another list as the case query reads it", () => {
    expect(searchCondition(undefined)).toBeUndefined();
    expect(searchCondition("Case 12")).toEqual({ field: "number", op: "is", value: 12 });
    expect(searchCondition("laptops")).toEqual({
      field: "title",
      op: "contains",
      value: "laptops",
    });
  });
});

describe("an Insight saved as a file (eow-c review 2)", () => {
  it("saves the writer's bytes, one byte-order mark first", () => {
    saveInsightCsv("insight.csv", insight());
    const text = vi.mocked(saveText).mock.calls.at(-1)?.[1] ?? "";
    expect(text.startsWith(CSV_BOM)).toBe(true);
    expect(text.slice(CSV_BOM.length).startsWith(CSV_BOM)).toBe(false);
  });
});
