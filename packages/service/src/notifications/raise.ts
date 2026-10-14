import { jobFailure } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { isServiceError } from "../errors.ts";
import { activeMembers, type Recipient } from "../members.ts";
import { activeGrants } from "../permissions.ts";
import { refuseArchived } from "../projects.ts";
import { inSavepoint } from "../registry/context.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { createNotice, noticeKey, RAISED_REQUIREMENT_PREFIX } from "./index.ts";
import { ACKNOWLEDGE_FAILURE } from "./templates.ts";

/**
 * A job that ran out of attempts is raised to a person (docs/product-principles.md, 2), in the
 * shape of a Camunda incident told in OfRecord's nouns (DECISIONS.md, recorded and raised): on a
 * Case, an acknowledgement Requirement assigned by email to whoever started the Case, or to those
 * who manage its Assignments when that person is gone, of them only those who may complete an
 * Assignment in the Project; with no Case, when none of them may, or when the Case refuses the
 * Requirement, a notice to the same people. Standard enforcement, so it may be waived or removed.
 * The words are plain (principle 10): the error and the audit event stay in the audit log, never in
 * what a person reads.
 */
export interface FailedJobSubject {
  /** The raised Requirement's name: "Deadline tracking failed: Budget review". */
  title: string;
  /** What could not be done, as a verb phrase: "track the deadline for Budget review". */
  what: string;
  caseId?: string;
  /**
   * Who to tell when there is no Case: the uploader of a Document Version, the requester of an
   * Audit package, or those who manage the Organization's definitions.
   */
  ownerActorIds?: string[];
  /** The Project of the owners' notice; null for an Organization-level one. */
  projectId?: string | null;
}

/** The job that failed, as the follow-up that records it knows it. */
interface FailedJob {
  id: string;
  kind: string;
  attempts: number;
}

/**
 * Who a Case's failure goes to: the Actor who started it while that Member is active, else every
 * active Member holding `project.assignments.manage` in the Project or Organization-wide; and of
 * them, the assignees an Assignment can reach, since the send job drops a notice to anyone without
 * `project.assignments.complete` in the Project. One read of the grants answers both.
 */
export async function caseRecipients(
  ctx: OperationContext,
  c: { created_by_actor_id: string; project_id: string },
  /** Someone never asked, such as the person whose mail failed, so it falls to the managers. */
  skip?: string,
): Promise<{ recipients: Recipient[]; assignees: Recipient[] }> {
  const starter =
    c.created_by_actor_id === skip ? [] : await activeMembers(ctx.tx, [c.created_by_actor_id]);
  const grants = await rows<{ actor_id: string; manages: boolean; completes: boolean }>(
    ctx.tx,
    sql`SELECT g.actor_id,
               bool_or('project.assignments.manage' = ANY(g.permissions)) AS manages,
               bool_or('project.assignments.complete' = ANY(g.permissions)) AS completes
          FROM ${activeGrants}
         WHERE (g.project_id IS NULL OR g.project_id = ${c.project_id})
           ${starter.length ? sql`AND g.actor_id = ${c.created_by_actor_id}` : sql``}
         GROUP BY g.actor_id`,
  );
  const recipients = starter.length
    ? starter
    : await activeMembers(
        ctx.tx,
        grants.filter((g) => g.manages && g.actor_id !== skip).map((g) => g.actor_id),
      );
  const completes = new Set(grants.filter((g) => g.completes).map((g) => g.actor_id));
  return { recipients, assignees: recipients.filter((r) => completes.has(r.actor_id)) };
}

export async function raiseFailedJob(
  ctx: OperationContext,
  input: { job: FailedJob; auditEventId: string; subject: FailedJobSubject },
): Promise<void> {
  const { job, auditEventId, subject } = input;
  let recipients: Recipient[] = [];
  let projectId: string | null = subject.projectId ?? null;
  if (subject.caseId) {
    const c = await one<{
      id: string;
      project_id: string;
      created_by_actor_id: string;
    }>(
      ctx.tx,
      sql`SELECT id, project_id, created_by_actor_id FROM cases WHERE id = ${subject.caseId}`,
    );
    if (c) {
      projectId = c.project_id;
      const { assignees, ...reached } = await caseRecipients(ctx, c);
      recipients = reached.recipients;
      // With nobody the Assignment could reach, the same people get a notice instead.
      if (assignees.length && (await raiseOnCase(ctx, c, assignees, input))) return;
    }
  }
  if (!subject.caseId && subject.ownerActorIds) {
    recipients = await activeMembers(ctx.tx, subject.ownerActorIds);
  }
  for (const r of recipients) {
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "job_failed",
      key: noticeKey.jobFailed(job.id, r.actor_id),
      actorId: r.actor_id,
      projectId,
      caseId: subject.caseId ?? null,
      assignmentId: null,
      detail: {
        job_id: job.id,
        job_kind: job.kind,
        audit_event_id: auditEventId,
        what: subject.what,
        attempts: job.attempts,
      },
    });
  }
}

/**
 * Adds the acknowledgement through `add-requirement` as the System, in a savepoint so a refusal
 * (the Case ended, or the Requirement is already there) leaves the transaction usable for the
 * notice instead. The Assignment and its notice follow from the command, as for any other.
 */
async function raiseOnCase(
  ctx: OperationContext,
  c: { id: string; project_id: string },
  recipients: { email: string }[],
  input: { job: FailedJob; subject: FailedJobSubject },
): Promise<boolean> {
  const { job, subject } = input;
  const requirement: Requirement = {
    id: `${RAISED_REQUIREMENT_PREFIX}${job.id}`,
    name: subject.title,
    kind: "acknowledgement",
    description: ACKNOWLEDGE_FAILURE,
    satisfiedBy: { any: true },
    assignment: { members: recipients.map((r) => r.email) },
    enforcement: "standard",
  };
  try {
    await inSavepoint(ctx, async (inner) => {
      await refuseArchived(inner.tx, c.project_id);
      await runCaseCommand(inner, caseCommands["add-requirement"], {
        projectId: c.project_id,
        caseId: c.id,
        body: { requirement, reason: jobFailure.sentence(subject.what, job.attempts) },
      });
    });
    return true;
  } catch (error) {
    if (isServiceError(error, "refused") || isServiceError(error, "not_found")) return false;
    throw error;
  }
}
