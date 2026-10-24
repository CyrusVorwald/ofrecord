import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { RequirementCatalog } from "./catalog.ts";

const requirement = (id: string, name: string) =>
  ({
    id,
    name,
    kind: "review",
    satisfiedBy: { any: true },
    assignment: { role: "Finance" },
  }) as Requirement;

describe("requirement catalog", () => {
  const definition = { requirements: [requirement("a", "A as defined")] } as ProcessDefinition;
  const catalog = RequirementCatalog.of(definition, [
    { kind: "added", requirementId: "a", spec: requirement("a", "A as added") },
    { kind: "removed", requirementId: "b", spec: requirement("b", "B as removed") },
    { kind: "added", requirementId: "c", spec: requirement("c", "C first") },
    { kind: "added", requirementId: "c", spec: requirement("c", "C latest") },
  ]);

  it("finds a spec as the engine does: the one added, then the definition's, then a removal's", () => {
    expect(catalog.spec("a")?.name).toBe("A as added");
    expect(catalog.changedSpec("b")?.name).toBe("B as removed");
    expect(catalog.name("b")).toBe("B as removed");
    expect(catalog.spec("c")?.name).toBe("C latest");
  });

  it("lists the definition's Requirements, then those added that it lacks, the latest per id", () => {
    expect(catalog.all().map((r) => r.name)).toEqual(["A as added", "C latest"]);
  });

  it("labels a Requirement by its name, and one no version names by its id made readable", () => {
    expect(catalog.label("a")).toBe("A as added");
    expect(catalog.label("budget_review")).not.toBe("budget_review");
    expect(catalog.names()).toEqual({ a: "A as added", b: "B as removed", c: "C latest" });
  });
});
