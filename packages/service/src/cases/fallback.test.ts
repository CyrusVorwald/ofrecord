import { FALLBACK_WHY, noticeLead } from "@ofrecord/engine";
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
    await h.installPurchaseRequest();
    await h.reviseProcess((definition) => ({
      ...definition,
      requirements: definition.requirements.map((r) =>
        r.id === "approval" ? { ...r, fallback: { members: [h.people.admin.email] } } : r,
      ),
    }));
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
    expect(approval?.whyYouMayAct).toBe(FALLBACK_WHY);
    const opened = await h.openAssignees(c.case.id, "approval");
    expect(opened.map((a) => a.actor_id)).toContain(h.people.admin.id);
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
