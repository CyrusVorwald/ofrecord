import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { runCaseCommand } from "../cases/command.ts";
import { isServiceError } from "../errors.ts";
import { type ActiveMember, activeMembers } from "../members.ts";
import { effectivePermissions } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { createNotice, noticeKey, RAISED_REQUIREMENT_PREFIX } from "./index.ts";
import { failureSentence } from "./templates.ts";

/**
 * A job that ran out of attempts is raised to a person (docs/product-principles.md, 2), in the
 * shape of a Camunda incident told in OfRecord's nouns (DECISIONS.md, recorded and raised): on a
 * Case, an acknowledgement Requirement assigned by email to whoever started the Case, or to those
 * who manage its Assignments when that person is gone, of them only those who may complete an
 * Assignment in the Project; with no Case, when none of them may, or when the Case refuses the
 * Requirement, a notice to the same people. Standard enforcement, so it may be waived or removed.
 * The words are plain (principle 10): the error and the audit event stay in the audit log and the
 * notice's detail, never in what a person reads.
 */
export interface FailedJobSubject {
  /** The raised Requirement's name: "Deadline check failed: Budget review". */
  title: string;
  /** What could not be done, as a verb phrase: "check the deadline for Budget review". */
  what: string;
  caseId?: string;
  /** Who to tell when there is no Case: the uploader of a Document Version. */
  ownerActorId?: string;
  /** The Project of the owner's notice; null for an Organization-level Document. */
  projectId?: string | null;
}

/** The job that failed, as the follow-up that records it knows it. */
export interface FailedJob {
  id: string;
  kind: string;
  attempts: number;
}

export type RaiseOutcome = "raised" | "notified" | "audited";

/**
 * Who a Case's failure goes to: the Actor who started it while that Member is active, else every
 * active Member holding `project.assignments.manage` in the Project or Organization-wide.
 */
async function caseRecipients(
  ctx: OperationContext,
  c: { created_by_actor_id: string; project_id: string },
): Promise<ActiveMember[]> {
  const starter = await activeMembers(ctx.tx, [c.created_by_actor_id]);
  if (starter.length) return starter;
  const managers = await rows<{ actor_id: string }>(
    ctx.tx,
    sql`SELECT DISTINCT m.actor_id
          FROM role_grants rg
          JOIN roles r ON r.id = rg.role_id
          JOIN members m ON m.id = rg.member_id
         WHERE rg.revoked_at IS NULL
           AND 'project.assignments.manage' = ANY(r.permissions)
           AND (rg.project_id IS NULL OR rg.project_id = ${c.project_id})`,
  );
  return activeMembers(
    ctx.tx,
    managers.map((m) => m.actor_id),
  );
}

/**
 * Those of `recipients` an Assignment in the Project can reach: the send job drops a notice to
 * anyone without `project.assignments.complete` there, so the acknowledgement names only them.
 */
async function mayComplete(
  ctx: OperationContext,
  recipients: ActiveMember[],
  projectId: string,
): Promise<ActiveMember[]> {
  const kept: ActiveMember[] = [];
  for (const r of recipients) {
    const permissions = await effectivePermissions(ctx.tx, r.actor_id);
    if (permissions.project(projectId).has("project.assignments.complete")) kept.push(r);
  }
  return kept;
}

export async function raiseFailedJob(
  ctx: OperationContext,
  input: { job: FailedJob; auditEventId: string; error: string; subject: FailedJobSubject },
): Promise<RaiseOutcome> {
  const { job, auditEventId, subject } = input;
  let recipients: ActiveMember[] = [];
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
      recipients = await caseRecipients(ctx, c);
      // With nobody the Assignment could reach, the same people get a notice instead.
      const assignees = await mayComplete(ctx, recipients, c.project_id);
      if (assignees.length && (await raiseOnCase(ctx, c, assignees, input))) return "raised";
    }
  }
  if (!subject.caseId && subject.ownerActorId) {
    recipients = await activeMembers(ctx.tx, [subject.ownerActorId]);
  }
  let notified = 0;
  for (const r of recipients) {
    const id = await createNotice(ctx.tx, scopeOf(ctx), {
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
    if (id) notified++;
  }
  return notified > 0 ? "notified" : "audited";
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
    description:
      "An administrator can see the error in the audit log. Acknowledge this once it is sorted out.",
    satisfiedBy: { any: true },
    assignment: { members: recipients.map((r) => r.email) },
    enforcement: "standard",
  };
  try {
    await ctx.tx.transaction((inner) =>
      runCaseCommand(
        { ...ctx, tx: inner },
        {
          projectId: c.project_id,
          caseId: c.id,
          command: "add-requirement",
          body: { requirement, reason: failureSentence(subject.what, job.attempts) },
        },
      ),
    );
    return true;
  } catch (error) {
    if (isServiceError(error, "refused") || isServiceError(error, "not_found")) return false;
    throw error;
  }
}
