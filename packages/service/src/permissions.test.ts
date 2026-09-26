import { describe, expect, it } from "vitest";
import { operations } from "./index.ts";
import { systemPermissions } from "./permissions.ts";

/** DECISIONS.md, the System Actor holds every named permission. */
describe("the System Actor's permissions", () => {
  it("include every permission an operation names and every one the engine or service checks by name", () => {
    const named = new Set<string>([
      ...operations.flatMap((o) => o.permissions),
      // Checked by name outside `permissions[]`: the engine's route check, eligibility at send time,
      // and who a raised failure goes to.
      "project.route",
      "project.assignments.complete",
      "project.assignments.manage",
    ]);
    const system = systemPermissions();
    const missing = [...named].filter((p) => !system.organization.has(p));
    expect(missing).toEqual([]);
    const project = system.project("any-project");
    expect([...named].filter((p) => !project.has(p))).toEqual([]);
  });
});
