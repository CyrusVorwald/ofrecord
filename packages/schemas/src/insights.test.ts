import { describe, expect, it } from "vitest";
import {
  type InsightSpec,
  insightMeasures,
  measures,
  NO_SLICE,
  segmentOf,
  sliceOf,
  specRefusal,
} from "./insights.ts";
import { builtInField, type QueryField } from "./query.ts";

// The pure rules of which slice and segment a measure reads, owned and pinned here; the service's
// insights test keeps the wiring through Postgres (schemas T-7).
const due: QueryField = { key: "attribute:due", name: "Due", kind: "date", many: false };
const fieldOf = (key: string) => (key === due.key ? due : builtInField("cases", key));
const refusal = (spec: InsightSpec) => specRefusal(spec, fieldOf);

describe("an Insight's spec", () => {
  it.each<[string, InsightSpec, ReturnType<typeof specRefusal>]>([
    ["its measure's slice", { measure: "cases" }, null],
    ["time in one stage", { measure: "time_in_stage", stages: ["review"] }, null],
    [
      "time in stage with no stage",
      { measure: "time_in_stage" },
      { path: "stages", message: "Choose at least one stage." },
    ],
    [
      "time in stage with none chosen",
      { measure: "time_in_stage", stages: [] },
      { path: "stages", message: "Choose at least one stage." },
    ],
    [
      "stages on a measure that reads none",
      { measure: "time_open", stages: ["review"] },
      { path: "stages", message: "Time open is not read by stage." },
    ],
    ["no slice", { measure: "cases", slice: NO_SLICE }, null],
    ["a date slice by month", { measure: "cases", slice: "started", bucket: "month" }, null],
    ["an Attribute's date by week", { measure: "cases", slice: due.key, bucket: "week" }, null],
    [
      "a field with no one value per row",
      { measure: "cases", slice: "party" },
      { path: "slice", message: "Cases cannot be sliced by Party." },
    ],
    // By each Role's pool and each person named (RL-11), never a segment, since a case waits on several.
    ["whom a case waits on", { measure: "cases", slice: "waiting_on" }, null],
    [
      "whom a case waits on as a segment",
      { measure: "cases", slice: "state", segment: "waiting_on" },
      { path: "segment", message: "Cases cannot be split by Waiting on." },
    ],
    [
      "a field the subject does not have",
      { measure: "cases", slice: "nope" },
      { path: "slice", message: "Cases cannot be sliced by nope." },
    ],
    [
      "a bucket on a slice that is no date",
      { measure: "cases", slice: "state", bucket: "month" },
      {
        path: "bucket",
        message: "Only a date slice is counted by day, week, month, quarter, or year.",
      },
    ],
    [
      "a bucket with no slice",
      { measure: "cases", slice: NO_SLICE, bucket: "day" },
      {
        path: "bucket",
        message: "Only a date slice is counted by day, week, month, quarter, or year.",
      },
    ],
    [
      "a segment on a measure split by its own",
      { measure: "returns", segment: "state" },
      { path: "segment", message: "Cases returned is already split by returned." },
    ],
    [
      "a date segment",
      { measure: "cases", segment: "started" },
      { path: "segment", message: "Cases cannot be split by Started." },
    ],
    [
      "the slice as its segment",
      { measure: "cases", slice: "state", segment: "state" },
      { path: "segment", message: "Choose a segment other than the slice." },
    ],
    [
      "a slice on a burn-up",
      { measure: "opened_and_closed", slice: "state" },
      {
        path: "slice",
        message: "Steps opened and closed is drawn over time; it takes no slice or segment.",
      },
    ],
    [
      "a segment on a burn-up",
      { measure: "opened_and_closed", segment: "state" },
      {
        path: "slice",
        message: "Steps opened and closed is drawn over time; it takes no slice or segment.",
      },
    ],
    ["a burn-up as it is", { measure: "opened_and_closed" }, null],
    ["a burn-up with no slice", { measure: "opened_and_closed", slice: NO_SLICE }, null],
  ])("%s", (_, spec, refused) => {
    expect(refusal(spec)).toEqual(refused);
  });

  it("reads its measure's slice and segment, and drops the measure's segment with its own slice", () => {
    expect(sliceOf({ measure: "requirements" })).toBe("requirement");
    expect(segmentOf({ measure: "requirements" })).toBe("timeliness");
    expect(segmentOf({ measure: "requirements", slice: "stage" })).toBeNull();
    expect(segmentOf({ measure: "requirements", slice: "stage", segment: "state" })).toBe("state");
    expect(segmentOf({ measure: "requirements", segment: NO_SLICE })).toBeNull();
    expect(sliceOf({ measure: "requirements", slice: NO_SLICE })).toBeNull();
    expect(sliceOf({ measure: "opened_and_closed" })).toBeNull();
  });
});

// The burn-up counts steps opened and closed, so its key says so (schemas B-12).
describe("the burn-up's key", () => {
  it("names what it counts", () => {
    expect(insightMeasures).toContain("opened_and_closed");
    expect(measures.opened_and_closed.name).toBe("Steps opened and closed");
  });
});
