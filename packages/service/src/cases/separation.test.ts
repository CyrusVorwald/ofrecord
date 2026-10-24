import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * Separation of duties past a decision (docs/case-model.md, Authority): someone barred from
 * deciding a Requirement cannot waive, remove, or override it instead; an Organization owner may,
 * and the history entry and the audit log record the bypass, as GitHub logs one.
 */
describe.skipIf(!hasDatabase())("separation of duties on waive, remove, and override", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const on = (caseId: string, requirement_id: string) => ({
    project_id: h.organization.projectId,
    case_id: caseId,
    requirement_id,
    reason: "Urgent",
  });

  it("refuses the person who submitted the case, though they may waive and route in the Project", async () => {
    // Admin is granted across the organization alone, which would make them an owner; a role of
    // the Project's own holds the same powers there.
    const roleId = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${roleId}, ${h.organization.organizationId}, 'Project lead',
                    ARRAY['project.read', 'project.cases.read_all', 'project.write', 'project.waive', 'project.route', 'project.override']::text[], ${h.people.admin.id})`,
      ),
    );
    await h.grantRole("requester", "Project lead", h.organization.projectId);
    const c = await h.submittedPurchase();
    const name = h.people.requester.displayName;
    await fails(
      h.run("waive-requirement", "requester", on(c.id, "budget")),
      "separation-of-duties",
      `${name} cannot waive Budget review because they submitted the case.`,
    );
    await fails(
      h.run("remove-requirement", "requester", on(c.id, "budget")),
      "separation-of-duties",
      `${name} cannot remove Budget review because they submitted the case.`,
    );
    const actions = (
      await h.run<{ evaluation: { actions: { command: string; requirementId?: string }[] } }>(
        "get-case",
        "requester",
        { project_id: h.organization.projectId, case_id: c.id },
      )
    ).evaluation.actions.filter((a) => a.requirementId === "budget");
    expect(actions.map((a) => a.command)).not.toContain("waive-requirement");
    expect(actions.map((a) => a.command)).not.toContain("remove-requirement");
  });

  it("lets an organization owner past it, recorded in the history and the audit log", async () => {
    await h.grantRole("admin", "Requester", null);
    const started = await h.startPurchase({ amount: "30000", by: "admin" });
    const caseId = started.case.id;
    await h.bindQuoteAndJustification(caseId, "admin");
    await h.decide("admin", caseId, "documents", "Submit");
    await h.run("waive-requirement", "admin", on(caseId, "budget"));
    const history = await h.run<{ items: { command: string; sentence: string }[] }>(
      "get-case-history",
      "reviewer",
      { project_id: h.organization.projectId, case_id: caseId },
    );
    expect(history.items.at(-1)?.sentence).toBe(
      "Avery Admin waived Budget review through the API: Urgent. Avery Admin acted past separation of duties as an organization owner, since they submitted the case.",
    );
    expect(await h.auditDetails("separation.bypassed", caseId)).toEqual([
      expect.objectContaining({
        command: "waive_requirement",
        requirement_id: "budget",
        decided_requirement_id: null,
      }),
    ]);
  });
});
