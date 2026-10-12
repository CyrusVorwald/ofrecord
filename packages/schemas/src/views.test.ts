import { describe, expect, it } from "vitest";
import { caseFilters, listCases } from "./contracts/cases.ts";
import { caseStates } from "./lists.ts";
import {
  CaseViewDefinition,
  CaseViewFilters,
  caseViewColumns,
  viewDefinitionSchemas,
} from "./views.ts";

const definition = {
  filters: { final_state: "active", assignee_actor_id: "me" },
  sort: "updated",
  direction: "desc",
  group: "process",
  columns: ["number", "title", "stage"],
};

/** The filters a View stores as JSON where `list-cases` reads text from a query string. */
const jsonTyped = ["overdue", "delivery_failed", "started_from", "started_until"];

describe("View definitions", () => {
  it("filter by list-cases inputs of the same name, with the same schema but for JSON's own types", () => {
    const inputs = listCases.input.shape;
    for (const [key, schema] of Object.entries(CaseViewFilters.shape)) {
      expect(Object.keys(inputs), key).toContain(key);
      if (!jsonTyped.includes(key)) {
        expect(schema, key).toBe(caseFilters[key as keyof typeof caseFilters]);
      }
    }
  });

  it("read every value list-cases reads, as JSON", () => {
    const samples: Record<string, unknown[]> = {
      final_state: [...caseStates],
      assignee_actor_id: ["me", "0190f0f0-0000-7000-8000-000000000001"],
      overdue: [true, false],
      delivery_failed: [true, false],
      stage_id: ["review"],
      requirement_id: ["budget"],
      milestone_id: ["approved"],
      party_record_id: ["0190f0f0-0000-7000-8000-000000000003"],
      started_from: ["2026-05-01T00:00:00Z"],
      started_until: ["2026-05-01T00:00:00+02:00"],
    };
    expect(Object.keys(samples).sort()).toEqual(Object.keys(CaseViewFilters.shape).sort());
    for (const [key, values] of Object.entries(samples)) {
      for (const value of values) {
        expect(CaseViewFilters.safeParse({ [key]: value }).success, `${key} ${value}`).toBe(true);
        const input = listCases.input.safeParse({
          project_id: "0190f0f0-0000-7000-8000-000000000002",
          [key]: typeof value === "boolean" ? String(value) : value,
        });
        expect(input.success, `list-cases ${key} ${value}`).toBe(true);
      }
    }
  });

  it("accept a saved list-cases query", () => {
    expect(CaseViewDefinition.parse(definition)).toEqual(definition);
    expect(
      CaseViewDefinition.parse({ ...definition, columns: [...caseViewColumns] }).columns,
    ).toHaveLength(10);
  });

  it("refuse an unknown filter, a repeated or unknown column, a grouping list-cases cannot keep whole, and no columns", () => {
    for (const bad of [
      { ...definition, filters: { owner: "me" } },
      { ...definition, filters: { assignee_actor_id: "someone" } },
      { ...definition, filters: { stage_id: "" } },
      { ...definition, filters: { requirement_id: "r".repeat(101) } },
      // A search is not a saved filter.
      { ...definition, filters: { q: "Northwind" } },
      { ...definition, group: "active_stage" },
      { ...definition, columns: ["number", "number"] },
      { ...definition, columns: ["budget"] },
      { ...definition, columns: [] },
      { ...definition, extra: true },
    ]) {
      expect(CaseViewDefinition.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(
      CaseViewDefinition.safeParse({ ...definition, columns: ["number", "number"] }).error
        ?.issues[0],
    ).toMatchObject({ path: ["columns"], message: "Name each column once." });
  });

  it("read a stored definition by its own schema version", () => {
    expect(viewDefinitionSchemas[1]?.parse(definition)).toEqual(definition);
  });
});
