import { noticeLead } from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * A fallback approver (docs/process-definition.md, Separation of duties): when the person who
 * submitted the case is the only one holding the approver's Role, the Process's fallback is asked,
 * told why, and may decide, as Ramp routes such a step to its fallback approver.
 */
describe.skipIf(!hasDatabase())("fallback approver", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    const { projectId, processId } = await h.installPurchaseRequest();
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const { definition } = current_version;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "approval" ? { ...r, fallback: { members: [h.people.admin.email] } } : r,
        ),
      },
    });
    // The requester is the only Approver: separation of duties bars them from their own case.
    await h.revokeGrants("approver", { role: "Approver" });
    await h.grantRole("requester", "Approver");
    await h.noticesAtOnce("admin");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("asks the fallback, says why, and lets them decide", async () => {
    const c = await h.purchaseToApproval();
    await h.drain();
    const at = { project_id: h.organization.projectId, case_id: c.case.id };
    const read = await h.run<{
      evaluation: {
        requirements: { id: string; waitingOn: string[]; whyYouMayAct?: string | null }[];
      };
    }>("get-case", "admin", at);
    const approval = read.evaluation.requirements.find((r) => r.id === "approval");
    expect(approval?.waitingOn).toEqual([h.people.admin.id]);
    // The engine says why in its own words, which its own test pins; no engine composer is exported.
    expect(approval?.whyYouMayAct).toEqual(expect.any(String));
    const opened = await h.sql("admin", (tx) =>
      rows<{ assignee_actor_id: string | null }>(
        tx,
        sql`SELECT a.assignee_actor_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${c.case.id} AND cr.requirement_id = 'approval' AND a.status = 'open'`,
      ),
    );
    expect(opened.map((a) => a.assignee_actor_id)).toContain(h.people.admin.id);
    const mail = await h.mailTo("admin");
    const [lead] = noticeLead("assigned", {
      requirement: "Approval",
      caseNumber: 1,
      fallback: true,
    });
    expect(mail.map((m) => m.text).join("\n")).toContain(lead);
    await h.decide("admin", c.case.id, "approval", "Approve");
    const after = await h.run<{ case: { state: string } }>("get-case", "admin", at);
    expect(after.case.state).not.toBe("active");
  });
});
