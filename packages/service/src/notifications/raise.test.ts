import { uuidv7 } from "@ofrecord/db/ids";
import type { OutboundEmail } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROCESS_VERSION_JOB } from "../documents/index.ts";
import { deadline, processVersion } from "../jobs/kinds/index.ts";
import { enqueue } from "../jobs/queue.ts";
import { RECORD_JOB_FAILURE_JOB } from "../jobs/record-failure.ts";
import type { JobKind, Worker } from "../jobs/worker.ts";
import { one, rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { SEND_NOTIFICATION_JOB, sendNotification } from "./index.ts";

const broken = (kind: JobKind): JobKind => ({
  ...kind,
  maxAttempts: 1,
  perform: undefined,
  async handler() {
    throw new Error("The disk is full.");
  },
});

describe.skipIf(!hasDatabase())("raising a job that ran out of attempts", () => {
  let h: Harness;
  /** A worker whose extra kinds replace two built-ins with failing ones and keep the rest. */
  let worker: Worker;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    worker = h.service.worker({
      id: `raise-${h.slug}`,
      kinds: {
        deadline: broken(deadline),
        [PROCESS_VERSION_JOB]: broken(processVersion),
      },
    });
  });
  afterAll(async () => {
    await h.close();
  });

  const scope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });

  /** Runs this file's worker until nothing is due; a failure is recorded on the round after it. */
  const run = async () => {
    for (let i = 0; i < 20 && (await worker.runOnce()) > 0; i++) {}
  };

  /** A deadline job for a Case's Budget review, not yet run; returns the job's id. */
  const deadlineJob = async (caseId: string) => {
    const row = await h.sql("admin", (tx) =>
      one<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = 'budget'`,
      ),
    );
    const jobId = await h.sql("admin", (tx) =>
      enqueue(tx, scope(), {
        kind: "deadline",
        payload: {
          case_id: caseId,
          case_requirement_id: row?.id,
          due_at: h.clock.now().toISOString(),
        },
        key: `test-deadline:${uuidv7()}`,
      }),
    );
    return jobId as string;
  };

  /** A failing deadline job for a Case's Budget review, run until recorded; returns the job's id. */
  const failDeadline = async (caseId: string) => {
    const jobId = await deadlineJob(caseId);
    await run();
    return jobId;
  };

  const auditOf = (kind: string, jobId: string) =>
    h.sql("admin", (tx) =>
      rows<{ id: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT id, detail FROM audit_events WHERE kind = ${kind} AND subject_id = ${jobId}`,
      ),
    );

  const addedRequirement = (caseId: string, jobId: string) =>
    h.sql("admin", (tx) =>
      rows<{
        status: string;
        assignee_actor_id: string | null;
        history_actor: string;
        command: string;
      }>(
        tx,
        sql`SELECT a.status, a.assignee_actor_id, h.actor_id AS history_actor, h.command
              FROM case_requirements cr
              JOIN case_history h ON h.id = cr.created_by_history_id
              LEFT JOIN assignments a ON a.case_requirement_id = cr.id
             WHERE cr.case_id = ${caseId} AND cr.requirement_id = ${`failed-job-${jobId}`}`,
      ),
    );

  /** A Case with Budget review open, started by the requester. */
  const submitted = async () => {
    const started = await h.startPurchase({ amount: "30000", vendor: "Northwind" });
    await h.bindQuoteAndJustification(started.case.id);
    await h.run("decide", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      requirement_id: "documents",
      outcome: "Submit",
    });
    await h.drain();
    return started.case;
  };

  it("raises an acknowledgement on the Case, assigned by email to whoever started it", async () => {
    const c = await submitted();
    const jobId = await failDeadline(c.id);
    const [failed] = await auditOf("job_failed", jobId);
    expect(failed?.detail.error).toBe("The disk is full.");
    const added = await addedRequirement(c.id, jobId);
    expect(added).toEqual([
      {
        status: "open",
        assignee_actor_id: h.people.requester.id,
        history_actor: h.organization.systemActorId,
        command: "add_requirement",
      },
    ]);
    const [row] = await h.sql("admin", (tx) =>
      rows<{ spec: { name: string; description: string } }>(
        tx,
        sql`SELECT spec FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = ${`failed-job-${jobId}`}`,
      ),
    );
    expect(row?.spec.name).toBe("Deadline check failed: Budget review");
    expect(row?.spec.description).toBe(
      "An administrator can see the error in the audit log. Acknowledge this once it is sorted out.",
    );
    // The worker with extra kinds still sends notices: the built-in kinds were kept.
    const mail = (await h.mailTo("requester")).filter(
      (m) => m.subject === `Something needs your attention on Case ${c.number}`,
    );
    expect(mail).toHaveLength(1);
    const message = mail[0] as OutboundEmail;
    expect(message.text).toContain(`Deadline check failed: Budget review (Case ${c.number}).`);
    expect(message.text).toContain("An administrator can see the error in the audit log.");
    // The error and the audit event stay in the audit log, out of what a person reads.
    expect(message.text).not.toContain(failed?.id as string);
    expect(message.text).not.toContain("The disk is full.");
    const resolved = await h.service.resolveMagicLink(h.linkIn(message));
    expect(resolved.ok && resolved.link.requirementId).toBe(`failed-job-${jobId}`);
    expect(await auditOf("after_commit_failed", jobId)).toEqual([]);
  });

  it("assigns it to those who manage Assignments when the starter is no longer a Member", async () => {
    const c = await submitted();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE members SET status = 'removed' WHERE id = ${h.people.requester.memberId}`,
      ),
    );
    try {
      const jobId = await failDeadline(c.id);
      const added = await addedRequirement(c.id, jobId);
      expect(added.map((a) => a.assignee_actor_id)).toEqual([h.people.admin.id]);
      const mail = (await h.mailTo("admin")).filter(
        (m) => m.subject === `Something needs your attention on Case ${c.number}`,
      );
      expect(mail).toHaveLength(1);
    } finally {
      await h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE members SET status = 'active' WHERE id = ${h.people.requester.memberId}`,
        ),
      );
    }
  });

  it("sends a notice and adds nothing on a Case that has ended", async () => {
    const c = await submitted();
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: c.id,
      reason: "Bought elsewhere.",
    });
    const jobId = await failDeadline(c.id);
    expect(await addedRequirement(c.id, jobId)).toEqual([]);
    const [failed] = await auditOf("job_failed", jobId);
    const notices = await h.sql("admin", (tx) =>
      rows<{
        kind: string;
        actor_id: string;
        sent_at: Date | null;
        detail: Record<string, unknown>;
      }>(
        tx,
        sql`SELECT kind, actor_id, sent_at, detail FROM notifications WHERE key = ${`job_failed:${jobId}:${h.people.requester.id}`}`,
      ),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.kind).toBe("job_failed");
    expect(notices[0]?.sent_at).toBeTruthy();
    expect(notices[0]?.detail).toMatchObject({ job_id: jobId, audit_event_id: failed?.id });
    const mail = (await h.mailTo("requester")).filter(
      (m) => m.subject === `Something needs your attention on Case ${c.number}`,
    );
    expect(mail).toHaveLength(1);
    expect(mail[0]?.text).toContain(
      "OfRecord could not check the deadline for Budget review after 1 try.",
    );
    expect(mail[0]?.text).toContain("An administrator can see the error in the audit log.");
    expect(mail[0]?.text).not.toContain(failed?.id as string);
    expect(mail[0]?.text).not.toMatch(/\/email\//);
  });

  it("tells the uploader when processing a Document fails, and raises nothing", async () => {
    const document = await h.seedDocument({
      name: "Signed quote",
      typeSlug: "quote",
      projectId: h.organization.projectId,
    });
    const versionId = document.versionIds[0] as string;
    const jobId = await h.sql("admin", (tx) =>
      enqueue(tx, scope(), {
        kind: PROCESS_VERSION_JOB,
        payload: { document_version_id: versionId, document_id: document.documentId },
        key: `test-process:${versionId}`,
      }),
    );
    await run();
    const [failed] = await auditOf("job_failed", jobId as string);
    expect(failed).toBeDefined();
    const mail = (await h.mailTo("admin")).filter(
      (m) =>
        m.subject === "Something needs your attention" &&
        m.text.includes("OfRecord could not process Signed quote after 1 try."),
    );
    expect(mail).toHaveLength(1);
    const raised = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE requirement_id = ${`failed-job-${jobId}`}`,
      ),
    );
    expect(raised).toEqual([]);
  });

  it("only audits a notice job that ran out of attempts", async () => {
    const mailer = h.service.worker({
      id: `mailer-${h.slug}`,
      kinds: { [SEND_NOTIFICATION_JOB]: broken(sendNotification) },
    });
    const jobId = await h.sql("admin", (tx) =>
      enqueue(tx, scope(), {
        kind: SEND_NOTIFICATION_JOB,
        payload: { notification_id: uuidv7() },
      }),
    );
    for (let i = 0; i < 20 && (await mailer.runOnce()) > 0; i++) {}
    expect(await auditOf("job_failed", jobId as string)).toHaveLength(1);
    const raised = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM notifications WHERE detail->>'job_id' = ${jobId as string}`,
      ),
    );
    expect(raised).toEqual([]);
    expect(await auditOf("after_commit_failed", jobId as string)).toEqual([]);
  });
  it("records a failure once however many times the follow-up runs", async () => {
    const c = await submitted();
    const jobId = await failDeadline(c.id);
    const [failed] = await auditOf("job_failed", jobId);
    if (!failed) throw new Error("The failure was not recorded.");
    const payload = {
      job_id: jobId,
      job_kind: "deadline",
      attempts: 1,
      error: "The disk is full.",
      payload: {},
    };
    for (const n of [1, 2]) {
      await h.sql("admin", (tx) =>
        enqueue(tx, scope(), {
          kind: RECORD_JOB_FAILURE_JOB,
          payload,
          key: `again-${n}:${jobId}`,
        }),
      );
      await run();
    }
    expect(await auditOf("job_failed", jobId)).toHaveLength(1);
    expect(await addedRequirement(c.id, jobId)).toHaveLength(1);
    const notices = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM notifications WHERE kind = 'job_failed' AND detail->>'job_id' = ${jobId}`,
      ),
    );
    expect(notices).toEqual([]);
  });

  it("records a failure once when two runs of its follow-up overlap", async () => {
    const c = await submitted();
    // The failed job's row, left where no worker claims it, and two follow-ups naming it.
    const jobId = await h.sql("admin", (tx) =>
      enqueue(tx, scope(), { kind: "test-never-claimed", payload: {} }),
    );
    const budget = await h.sql("admin", (tx) =>
      one<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = 'budget'`,
      ),
    );
    const payload = {
      job_id: jobId,
      job_kind: "deadline",
      attempts: 3,
      error: "The disk is full.",
      payload: { case_id: c.id, case_requirement_id: budget?.id, due_at: h.clock.now() },
    };
    for (const n of [1, 2]) {
      await h.sql("admin", (tx) =>
        enqueue(tx, scope(), {
          kind: RECORD_JOB_FAILURE_JOB,
          payload,
          key: `overlap-${n}:${jobId}`,
        }),
      );
    }
    // One claim takes both, and the worker runs them at once.
    const wide = h.service.worker({ id: `overlap-${h.slug}`, concurrency: 16 });
    for (let i = 0; i < 20 && (await wide.runOnce()) > 0; i++) {}
    expect(await auditOf("job_failed", jobId as string)).toHaveLength(1);
    expect(await addedRequirement(c.id, jobId as string)).toHaveLength(1);
    const notices = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM notifications WHERE kind = 'job_failed' AND detail->>'job_id' = ${jobId}`,
      ),
    );
    expect(notices).toEqual([]);
  });

  it("sends a notice and adds nothing when nobody it would ask may complete an Assignment", async () => {
    const c = await submitted();
    const organizationId = h.organization.organizationId;
    const roleId = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${roleId}, ${organizationId}, 'Assignment manager',
                    ARRAY['project.read', 'project.assignments.manage']::text[], ${h.people.admin.id})`,
      ),
    );
    const manager = await h.service.createMember(h.caller("admin").session, {
      email: "manager@example.com",
      displayName: "Morgan Manager",
      issuer: "https://idp.test",
      subject: "manager",
      status: "active",
      grants: [{ roleId, projectId: h.organization.projectId }],
      now: h.clock.now(),
    });
    const jobId = await deadlineJob(c.id);
    // The starter and the Admin are gone, so only the manager is left to ask.
    const setStatus = (status: string) =>
      h.sql("approver", (tx) =>
        tx.execute(
          sql`UPDATE members SET status = ${status}
               WHERE id IN (${h.people.requester.memberId}, ${h.people.admin.memberId})`,
        ),
      );
    await setStatus("removed");
    try {
      await run();
    } finally {
      await setStatus("active");
    }
    expect(await auditOf("job_failed", jobId)).toHaveLength(1);
    expect(await addedRequirement(c.id, jobId)).toEqual([]);
    const notices = await h.sql("admin", (tx) =>
      rows<{ actor_id: string; sent_at: Date | null }>(
        tx,
        sql`SELECT actor_id, sent_at FROM notifications WHERE kind = 'job_failed' AND detail->>'job_id' = ${jobId}`,
      ),
    );
    expect(notices.map((n) => n.actor_id)).toEqual([manager.actorId]);
    expect(notices[0]?.sent_at).toBeTruthy();
  });
});
