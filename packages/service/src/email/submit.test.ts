import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * The emailed page's one Submit (`emailSubmit`; quality api D-4): the files chosen go with the
 * decision only when its Outcome satisfies the Requirement, the engine's rule; with any other they
 * are neither stored nor checked, and the decision is recorded without them.
 */
describe.skipIf(!hasDatabase())("submitting from an emailed page", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  /** A link for the approver toward a Case's approval. */
  const approvalLink = async (caseId: string): Promise<ResolvedLink> => {
    const secret = await h.sql("admin", async (tx) => {
      const [assignment] = await rows<{ id: string; project_id: string }>(
        tx,
        sql`SELECT a.id, a.project_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND cr.requirement_id = 'approval' AND a.status = 'open'
             ORDER BY a.id DESC LIMIT 1`,
      );
      if (!assignment) throw new Error("The approval has no open Assignment.");
      const issued = await issueMagicLink(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        {
          actorId: h.people.approver.id,
          assignmentId: assignment.id,
          projectId: assignment.project_id,
          publicUrl: h.publicUrl,
        },
      );
      return issued.secret;
    });
    const resolved = await h.service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(`The link did not open: ${resolved.reason}`);
    return resolved.link;
  };

  const uploads = async () =>
    (
      await h.sql("system", (tx) =>
        rows<{ n: string }>(tx, sql`SELECT count(*) AS n FROM pending_uploads`),
      )
    )[0]?.n;

  it("records a Return with a file chosen, storing and reserving nothing for the file", async () => {
    const started = await h.purchaseToApproval({ vendor: "Returned With A File" });
    const link = await approvalLink(started.case.id);
    const { decision_evidence_ids } = await h.run<{ decision_evidence_ids: string[] }>(
      "get-case",
      "approver",
      { project_id: link.projectId, case_id: started.case.id },
    );
    const before = await uploads();
    const body = new Blob(["A quote the approver should not add."]).stream();
    const submitted = await h.service.emailSubmit(link, {
      files: [
        {
          body,
          contentType: "text/plain",
          sizeBytes: 36,
          originalName: "quote.txt",
          documentTypeSlug: "quote",
        },
      ],
      decide: { outcome: "Return", rationale: "Needs a second quote." },
      shown: decision_evidence_ids,
    });
    expect(submitted).toEqual({ bound: [], filesAdded: false });
    expect(await uploads()).toBe(before);
    const decided = await h.sql("admin", (tx) =>
      rows<{ outcome: string }>(
        tx,
        sql`SELECT d.outcome FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${started.case.id} AND cr.requirement_id = 'approval'`,
      ),
    );
    expect(decided).toEqual([{ outcome: "Return" }]);
  });

  it("records a Return with a file over the size limit chosen, the file not checked", async () => {
    const started = await h.purchaseToApproval({ vendor: "Returned With A Large File" });
    const link = await approvalLink(started.case.id);
    const { decision_evidence_ids } = await h.run<{ decision_evidence_ids: string[] }>(
      "get-case",
      "approver",
      { project_id: link.projectId, case_id: started.case.id },
    );
    const submitted = await h.service.emailSubmit(link, {
      files: [
        {
          body: new Blob(["Stated larger than it is."]).stream(),
          contentType: "text/plain",
          sizeBytes: EMAIL_UPLOAD_MAX_BYTES + 1,
          originalName: "large.txt",
          documentTypeSlug: "quote",
        },
      ],
      decide: { outcome: "Return", rationale: "Needs a second quote." },
      shown: decision_evidence_ids,
    });
    expect(submitted).toEqual({ bound: [], filesAdded: false });
    const decided = await h.sql("admin", (tx) =>
      rows<{ outcome: string }>(
        tx,
        sql`SELECT d.outcome FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${started.case.id} AND cr.requirement_id = 'approval'`,
      ),
    );
    expect(decided).toEqual([{ outcome: "Return" }]);
  });
});
