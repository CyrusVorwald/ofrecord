import { describe, expect, it } from "vitest";
import {
  CaseViewDefinition,
  readViewDefinition,
  storedDefinition,
  VIEW_DEFINITION_SCHEMA_VERSION,
} from "./views.ts";

const definition = {
  filter: {
    and: [
      { field: "state", op: "any_of", value: ["active"] },
      { field: "waiting_on", op: "any_of", value: ["me"] },
    ],
  },
  sort: "updated",
  direction: "desc",
  group: "process",
  columns: ["number", "title", "stage"],
};

describe("View definitions", () => {
  it("accept a saved case query, with or without columns, the columns a list shows", () => {
    const shown = { ...definition, columns: ["number", "stage"] };
    expect(CaseViewDefinition.parse(shown)).toEqual(shown);
    const { columns: _columns, ...current } = definition;
    expect(CaseViewDefinition.parse(current)).toEqual(current);
    // A column no list shows is dropped as the View is stored.
    expect(storedDefinition(CaseViewDefinition.parse(definition)).columns).toEqual([
      "number",
      "stage",
    ]);
  });

  it("keep one filter mechanism: the case query's tree, never flat filters", () => {
    expect(CaseViewDefinition.safeParse({ ...definition, filters: {} }).success).toBe(false);
    expect(
      CaseViewDefinition.safeParse({ ...definition, filters: { final_state: "active" } }).success,
    ).toBe(false);
  });

  it("read a stored definition by the one version Views are stored under", () => {
    expect(readViewDefinition(VIEW_DEFINITION_SCHEMA_VERSION, definition)).toEqual({
      ...definition,
      columns: ["number", "stage"],
    });
    expect(() => readViewDefinition(1, definition)).toThrow();
  });

  it("refuse an unknown field and a grouping list-cases cannot keep whole", () => {
    for (const bad of [
      { ...definition, group: "active_stage" },
      { ...definition, sort: "attribute", sort_attribute: "amount" },
      { ...definition, extra: true },
    ]) {
      expect(CaseViewDefinition.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
