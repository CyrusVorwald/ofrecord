import { EMAIL_UPLOAD_BYTES_MAX } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { fileSizeText } from "../documents/files.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { emailFile, stageByEmail } from "../testing/participants.ts";

/**
 * The emailed page's one Submit (`emailSubmit`; quality api D-4): the files chosen go with the
 * decision only when its Outcome satisfies the Requirement, the engine's rule; with any other they
 * are deleted once the Outcome is read, never checked, and the decision is recorded without them.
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

  const pendingRow = (id: string) =>
    h.sql("system", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM pending_uploads WHERE id = ${id}`),
    );
  const outcomes = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{ outcome: string }>(
        tx,
        sql`SELECT d.outcome FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${caseId} AND cr.requirement_id = 'approval'`,
      ),
    );
  const shownOn = async (link: ResolvedLink, caseId: string) =>
    (
      await h.run<{ decision_evidence_ids: string[] }>("get-case", "approver", {
        project_id: link.projectId,
        case_id: caseId,
      })
    ).decision_evidence_ids;

  it("records a Return with a file chosen, deleting the staged file, whose row the sweep removes", async () => {
    const started = await h.purchaseToApproval({ vendor: "Returned With A File" });
    const link = await approvalLink(started.case.id);
    const shown = await shownOn(link, started.case.id);
    // Staged two hours before the database's clock, so its row has expired by the sweep's.
    const resume = h.clock.now();
    const [db] = await h.sql("admin", (tx) => rows<{ now: Date }>(tx, sql`SELECT now()`));
    h.clock.set(new Date((db as { now: Date }).now.getTime() - 2 * 3_600_000));
    const staged = await stageByEmail(h, link, emailFile("A quote the approver should not add."));
    h.clock.set(resume);
    expect(h.ports.storage.objects.has(staged.key)).toBe(true);
    const submitted = await h.service.emailSubmit(link, {
      files: [{ file: staged, documentTypeSlug: "quote" }],
      decide: { outcome: "Return", rationale: "Needs a second quote." },
      shown,
    });
    expect(submitted).toEqual({ bound: [], filesAdded: false });
    expect(await outcomes(started.case.id)).toEqual([{ outcome: "Return" }]);
    expect(h.ports.storage.objects.has(staged.key)).toBe(false);
    // The app may not delete the row; the worker's sweep of unconfirmed uploads does.
    expect(await pendingRow(staged.id)).toHaveLength(1);
    await h.worker.maintenance();
    expect(await pendingRow(staged.id)).toEqual([]);
  });

  it("records a Return with a file over the size limit chosen, the file not checked", async () => {
    const started = await h.purchaseToApproval({ vendor: "Returned With A Large File" });
    const link = await approvalLink(started.case.id);
    const submitted = await h.service.emailSubmit(link, {
      files: [{ file: { tooLarge: true }, documentTypeSlug: "quote" }],
      decide: { outcome: "Return", rationale: "Needs a second quote." },
      shown: await shownOn(link, started.case.id),
    });
    expect(submitted).toEqual({ bound: [], filesAdded: false });
    expect(await outcomes(started.case.id)).toEqual([{ outcome: "Return" }]);
  });

  it("refuses a file over the size limit with an Outcome that takes it, deleting every staged file", async () => {
    const started = await h.purchaseToApproval({ vendor: "Approved With A Large File" });
    const link = await approvalLink(started.case.id);
    const staged = await stageByEmail(h, link, emailFile("A quote."));
    await expect(
      h.service.emailSubmit(link, {
        files: [
          { file: staged, documentTypeSlug: "quote" },
          { file: { tooLarge: true }, documentTypeSlug: "justification" },
        ],
        decide: { outcome: "Approve", rationale: "Fine." },
        shown: await shownOn(link, started.case.id),
      }),
    ).rejects.toThrow(`Choose a file up to ${fileSizeText(EMAIL_UPLOAD_BYTES_MAX)}.`);
    expect(h.ports.storage.objects.has(staged.key)).toBe(false);
    expect(await outcomes(started.case.id)).toEqual([]);
  });
});
