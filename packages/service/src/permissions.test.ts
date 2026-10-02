import { describe, expect, it } from "vitest";
import { operations } from "./index.ts";
import { builtinRoles, readAllCases as readAll, systemPermissions } from "./permissions.ts";
import { purchaseRequestTemplate } from "./templates/purchase-request.ts";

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
      // Who a Role pool asks reads it (cases/eligibility.ts).
      readAll,
    ]);
    const system = systemPermissions();
    const missing = [...named].filter((p) => !system.organization.has(p));
    expect(missing).toEqual([]);
    const project = system.project("any-project");
    expect([...named].filter((p) => !project.has(p))).toEqual([]);
  });
});

/** DECISIONS.md, a requester reads their own cases. */
describe("reading every case", () => {
  it("is held by Admin, Contributor, and Viewer, and the Requester Role holds Contributor's others", () => {
    expect(builtinRoles.Admin).toContain(readAll);
    expect(builtinRoles.Contributor).toContain(readAll);
    expect(builtinRoles.Viewer).toContain(readAll);
    const requester = purchaseRequestTemplate.roles.Requester;
    expect([...requester, readAll].sort()).toEqual([...builtinRoles.Contributor].sort());
  });

  it("is held by the purchase request's reviewer and approver Roles, not its Requester Role", () => {
    const holders = Object.entries(purchaseRequestTemplate.roles)
      .filter(([, permissions]) => permissions.includes(readAll))
      .map(([name]) => name);
    expect(holders).toEqual(["Finance", "Legal", "Approver"]);
  });
});
