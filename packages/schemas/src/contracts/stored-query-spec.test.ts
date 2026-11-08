import { describe, expect, it } from "vitest";
import { QueryRun, StoredQuerySpec } from "./insights.ts";

const spec = {
  project_id: "0190f0f0-0000-7000-8000-000000000002",
  filter: { and: [] },
  q: null,
  measure: "time_to_decide",
  slice: "process",
  segment: null,
  bucket: null,
  percentiles: [50, 90],
  since: null,
  drill: null,
};

describe("a query run's stored query", () => {
  it("is read back whole, every part named", () => {
    expect(StoredQuerySpec.parse(spec)).toEqual(spec);
  });

  it("is refused when it is not a query a run stores, never cast", () => {
    for (const bad of [
      { ...spec, measure: "nothing" },
      { ...spec, filter: { field: 1 } },
      { ...spec, extra: true },
      { ...spec, percentiles: undefined },
    ])
      expect(StoredQuerySpec.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

// A run answers the query it stored, typed, and the rule that let it read (schemas A-13).
describe("a query run as it is answered", () => {
  it("carries its stored query and its permission rule typed", () => {
    expect(QueryRun.shape.spec.safeParse(spec).success).toBe(true);
    const { measure: _, ...noMeasure } = spec;
    expect(QueryRun.shape.spec.safeParse(noMeasure).success).toBe(false);
    const rule = { kind: "rule", layer: "project", id: "r", version: 1, effect: "act" };
    expect(QueryRun.shape.permission.safeParse({ rule, matched: [rule] }).success).toBe(true);
    expect(QueryRun.shape.permission.safeParse({ any: "thing" }).success).toBe(false);
  });
});
