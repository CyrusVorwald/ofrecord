import { sql } from "drizzle-orm";
import { AUDIT_PACKAGE_JOB, generateAuditPackage } from "../../audit-package/job.ts";
import { repairProjections } from "../../cases/projections.ts";
import { loadRequirementSpec } from "../../cases/sign-in.ts";
import {
  failDocumentVersion,
  PROCESS_VERSION_JOB,
  processDocumentVersion,
} from "../../documents/index.ts";
import { checkSourceVersions, SOURCE_CHECK_JOB } from "../../documents/source-check.ts";
import { emitEvents } from "../../events.ts";
import {
  noticeOverdue,
  SEND_NOTIFICATION_JOB,
  sendNotification,
} from "../../notifications/index.ts";
import { one, rows } from "../../session/index.ts";
import { RECORD_JOB_FAILURE_JOB, recordJobFailure } from "../record-failure.ts";
import type { JobKind } from "../worker.ts";

/**
 * The Phase 1 job kinds. A deadline re-checks at fire time (docs/case-model.md: deadlines are
 * durable jobs; docs/product-principles.md: nothing is silently overdue); projections rebuild on
 * request; a document version is processed after its bytes are confirmed; sources are polled for
 * changes; a notice is sent; a failure is recorded. Each but the last two says what it was for, so a job that runs out of
 * attempts is raised to a person.
 */
export const deadline: JobKind = {
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const requirementRowId = job.payload.case_requirement_id as string;
    const dueAt = new Date(job.payload.due_at as string);
    const requirement = await one<{
      id: string;
      case_id: string;
      requirement_id: string;
      status: string;
      due_at: Date | null;
    }>(
      ctx.tx,
      sql`SELECT id, case_id, requirement_id, status, due_at FROM case_requirements WHERE id = ${requirementRowId}`,
    );
    // Reopened, satisfied, withdrawn, or rescheduled since: nothing to say.
    if (
      requirement?.status !== "open" ||
      !requirement.due_at ||
      requirement.due_at.getTime() !== dueAt.getTime()
    )
      return;
    if (requirement.due_at > ctx.now) return;
    const ended = await one<{ final_state: string | null }>(
      ctx.tx,
      sql`SELECT final_state FROM cases WHERE id = ${requirement.case_id}`,
    );
    if (!ended || ended.final_state) return;
    const open = await rows<{ id: string; assignee_actor_id: string | null }>(
      ctx.tx,
      sql`SELECT id, assignee_actor_id FROM assignments WHERE case_requirement_id = ${requirement.id} AND status = 'open'`,
    );
    await emitEvents(
      ctx.tx,
      { organizationId: ctx.session.organizationId, actorId: ctx.actor.id, now: ctx.now },
      [
        {
          type: "assignment.overdue",
          subjectId: requirement.id,
          caseId: requirement.case_id,
          payload: {
            case_id: requirement.case_id,
            requirement_id: requirement.requirement_id,
            due_at: requirement.due_at.toISOString(),
            assignment_ids: open.map((a) => a.id),
            assignee_actor_ids: open.map((a) => a.assignee_actor_id),
          },
        },
      ],
    );
    await noticeOverdue(ctx, {
      caseId: requirement.case_id,
      requirementId: requirement.requirement_id,
      assignments: open,
    });
  },
  async failure(ctx, job) {
    const spec = await loadRequirementSpec(ctx.tx, job.payload.case_requirement_id as string);
    const name = spec?.name ?? "a requirement";
    return {
      title: `Deadline check failed: ${name}`,
      what: `check the deadline for ${name}`,
      caseId: job.payload.case_id as string,
    };
  },
};

export const rebuildProjections: JobKind = {
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await repairProjections(ctx.tx, {
      caseId: job.payload.case_id as string,
      now: ctx.now,
      by: ctx.actor.id,
    });
  },
  async failure(ctx, job) {
    const caseId = job.payload.case_id as string;
    const found = await one<{ number: number }>(
      ctx.tx,
      sql`SELECT number FROM cases WHERE id = ${caseId}`,
    );
    const n = found ? `Case ${found.number}` : "a Case";
    return { title: `Status refresh failed: ${n}`, what: `refresh the status of ${n}`, caseId };
  },
};

export const processVersion: JobKind = {
  maxAttempts: 5,
  leaseSeconds: 600,
  async handler(ctx, job) {
    await processDocumentVersion(ctx, job.payload.document_version_id as string);
  },
  /** A Version that could not be processed is failed, so it is never left half done. */
  async onFailed(ctx, job) {
    await failDocumentVersion(ctx, job.payload.document_version_id as string);
  },
  async failure(ctx, job) {
    const version = await one<{
      created_by_actor_id: string;
      project_id: string | null;
      name: string;
    }>(
      ctx.tx,
      sql`SELECT v.created_by_actor_id, v.project_id, d.name FROM document_versions v JOIN documents d ON d.id = v.document_id
           WHERE v.id = ${job.payload.document_version_id as string}`,
    );
    if (!version) return null;
    return {
      title: `Processing failed: ${version.name}`,
      what: `process ${version.name}`,
      ownerActorId: version.created_by_actor_id,
      projectId: version.project_id,
    };
  },
};

/**
 * A failing mailer is only audited, never raised, so it cannot cause more mail; a failing record of
 * a failure is audited by the worker itself. Every worker also knows `record-job-failure` without
 * being told.
 */
export const jobKinds: Record<string, JobKind> = {
  deadline,
  "rebuild-projections": rebuildProjections,
  [PROCESS_VERSION_JOB]: processVersion,
  [SOURCE_CHECK_JOB]: checkSourceVersions,
  [AUDIT_PACKAGE_JOB]: generateAuditPackage,
  [SEND_NOTIFICATION_JOB]: sendNotification,
  [RECORD_JOB_FAILURE_JOB]: recordJobFailure,
};
