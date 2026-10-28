import { jobFailure } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { starterIdOf } from "../cases/starter.ts";
import { isServiceError } from "../errors.ts";
import type { FailedJobSubject } from "../jobs/kind.ts";
import { activeMembers, type Recipient } from "../members.ts";
import { activeGrants } from "../permissions.ts";
import { refuseArchived } from "../projects.ts";
import { inSavepoint } from "../registry/context.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { createNotice, noticeKey, RAISED_REQUIREMENT_PREFIX } from "./index.ts";
import { ACKNOWLEDGE_FAILURE } from "./templates.ts";

/** The job that failed, as the follow-up that records it knows it. */
interface FailedJob {
  id: string;
  kind: string;
  attempts: number;
}

/**
 * Who a Case's failure goes to: its starter (`starterIdOf`) while that Member is active, else every
 * active Member holding `project.assignments.manage` in the Project or Organization-wide; and of
 * them, the assignees an Assignment can reach, since the send job drops a notice to anyone without
 * `project.assignments.complete` in the Project. One read of the grants answers both.
 */
export async function caseRecipients(
  ctx: OperationContext,
  c: { created_by_actor_id: string; requested_for_actor_id: string | null; project_id: string },
  /** Someone never asked, such as the person whose mail failed, so it falls to the managers. */
  skip?: string,
): Promise<{ recipients: Recipient[]; assignees: Recipient[] }> {
  const starterId = starterIdOf(c);
  const starter = starterId === skip ? [] : await activeMembers(ctx.tx, [starterId]);
  const grants = await rows<{ actor_id: string; manages: boolean; completes: boolean }>(
    ctx.tx,
    sql`SELECT g.actor_id,
               bool_or('project.assignments.manage' = ANY(g.permissions)) AS manages,
               bool_or('project.assignments.complete' = ANY(g.permissions)) AS completes
          FROM ${activeGrants}
         WHERE (g.project_id IS NULL OR g.project_id = ${c.project_id})
           ${starter.length ? sql`AND g.actor_id = ${starterId}` : sql``}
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
      requested_for_actor_id: string | null;
    }>(
      ctx.tx,
      sql`SELECT id, project_id, created_by_actor_id, requested_for_actor_id FROM cases WHERE id = ${subject.caseId}`,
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
 * Adds an acknowledgement the System raises on a Case (a failed job's here, a failed delivery's in
 * delivery.ts) through `add-requirement`, satisfied by any one of `members`, in a savepoint so a
 * refusal (the Case ended or its Project is archived, or the Requirement is already there) leaves
 * the transaction usable for a notice instead. The Assignment and its notice follow from the
 * command, as for any other. Answers whether it was raised.
 */
export async function raiseAcknowledgement(
  ctx: OperationContext,
  on: { caseId: string; projectId: string },
  raised: Pick<Requirement, "id" | "name" | "description" | "nudge"> & {
    members: readonly string[];
    reason: string;
  },
): Promise<boolean> {
  const { members, reason, ...named } = raised;
  const requirement: Requirement = {
    ...named,
    kind: "acknowledgement",
    satisfiedBy: { any: true },
    assignment: { members: [...members] },
    enforcement: "standard",
  };
  try {
    await inSavepoint(ctx, async (inner) => {
      // The registry's guard for every write, kept so this write is no exception: it refuses an
      // archived Project and holds the Project's key-share lock before the Case's, as theirs do. No
      // open Case is on an archived Project today, so no test reaches it: archive-project counts open
      // cases under the Project's FOR UPDATE and refuses any, and start-case, an import, and
      // reopen-case each refuse an archived Project; restore-project unarchives it first. A raise on
      // an ended Case is refused either way ("sends a notice and adds nothing on a Case that has
      // ended", raise.test.ts). Dropping it is safe only while all of that holds.
      await refuseArchived(inner.tx, on.projectId);
      await runCaseCommand(inner, caseCommands["add-requirement"], {
        projectId: on.projectId,
        caseId: on.caseId,
        body: { requirement, reason },
      });
    });
    return true;
  } catch (error) {
    if (isServiceError(error, "refused") || isServiceError(error, "not_found")) return false;
    throw error;
  }
}

/** A failed job's acknowledgement on its Case, to `recipients`. */
const raiseOnCase = (
  ctx: OperationContext,
  c: { id: string; project_id: string },
  recipients: { email: string }[],
  { job, subject }: { job: FailedJob; subject: FailedJobSubject },
) =>
  raiseAcknowledgement(
    ctx,
    { caseId: c.id, projectId: c.project_id },
    {
      id: `${RAISED_REQUIREMENT_PREFIX}${job.id}`,
      name: subject.title,
      description: ACKNOWLEDGE_FAILURE,
      members: recipients.map((r) => r.email),
      reason: jobFailure.sentence(subject.what, job.attempts),
    },
  );
