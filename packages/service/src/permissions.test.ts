import type { PermissionName } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { operations } from "./index.ts";
import {
  builtinRoles,
  effectivePermissions,
  ensureCheckActor,
  holds,
  readAllCases as readAll,
  systemPermissions,
} from "./permissions.ts";
import { scopeOf } from "./scope.ts";
import { one } from "./session/index.ts";
import { purchaseRequestTemplate } from "./templates/purchase-request.ts";
import { asOwner, createHarness, type Harness, hasDatabase } from "./testing/harness.ts";

/** DECISIONS.md, the System Actor holds every named permission. */
describe("the System Actor's permissions", () => {
  it("include every permission an operation names and every one the engine or service checks by name", () => {
    const named = new Set<PermissionName>([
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
  it("is held by every built-in Role, and the Requester Role holds Contributor's others", () => {
    for (const permissions of Object.values(builtinRoles)) expect(permissions).toContain(readAll);
    const requester = purchaseRequestTemplate.roles.Requester;
    expect([...requester, readAll].sort()).toEqual([...builtinRoles.Contributor].sort());
  });

  it("is held by the purchase request's reviewer and approver Roles, not its Requester Role", () => {
    const holders = Object.entries(purchaseRequestTemplate.roles)
      .filter(([, permissions]: [string, readonly PermissionName[]]) =>
        permissions.includes(readAll),
      )
      .map(([name]) => name);
    expect(holders).toEqual(["Finance", "Legal", "Approver"]);
  });
});

/** An Actor that is not a Member holds what its actor grants give it (A). */
describe.skipIf(!hasDatabase())("an actor grant", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("gives the check actor its one permission in a project with a deciding version, and no other project", async () => {
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Facilities" });
    const actorId = await h.inContext("admin", async (ctx) => {
      await ensureCheckActor(ctx.tx, scopeOf(ctx), h.organization.projectId);
      await ensureCheckActor(ctx.tx, scopeOf(ctx), h.organization.projectId);
      return (await one<{ id: string }>(ctx.tx, sql`SELECT id FROM actors WHERE kind = 'check'`))
        ?.id as string;
    });
    const held = await h.sql("admin", (tx) => effectivePermissions(tx, actorId));
    expect([...held.organization]).toEqual([]);
    expect([...held.project(h.organization.projectId)]).toEqual(["project.assignments.complete"]);
    expect([...held.project(other.id)]).toEqual([]);
    expect(() => held.require("project.assignments.complete", other.id)).toThrow(
      "That project was not found.",
    );
    expect(await h.sql("admin", (tx) => holds(tx, actorId, "project.write", null))).toBe(false);
  });

  it("never grants the check actor again in a project where its grant was revoked (review N5)", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Grounds" });
    const actorId = await h.inContext("admin", async (ctx) => {
      await ensureCheckActor(ctx.tx, scopeOf(ctx), project.id);
      return (await one<{ id: string }>(ctx.tx, sql`SELECT id FROM actors WHERE kind = 'check'`))
        ?.id as string;
    });
    await asOwner(
      h,
      ["actor_grants"],
      sql`UPDATE actor_grants SET revoked_at = now() WHERE actor_id = ${actorId} AND project_id = ${project.id}`,
    );
    await h.inContext("admin", (ctx) => ensureCheckActor(ctx.tx, scopeOf(ctx), project.id));
    const held = await h.sql("admin", (tx) => effectivePermissions(tx, actorId));
    expect([...held.project(project.id)]).toEqual([]);
  });
});
