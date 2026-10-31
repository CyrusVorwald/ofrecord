import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { type DeliveryFailureKind, deliveryFailure, evaluate, SOMEONE } from "@ofrecord/engine";
import { type DeliveryFailure, type DeliveryReport, deliveryFailures } from "@ofrecord/ports";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { loadCase } from "../cases/load-state.ts";
import { ServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { systemActorOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, withSession } from "../session/index.ts";
import { markAddress } from "./addresses.ts";
import {
  CHECK_NOTICE_OPENED_JOB,
  DELIVERY_REQUIREMENT_PREFIX,
  enqueueFailure,
  failureKey,
  openedKey,
  RECORD_DELIVERY_FAILURE_JOB,
} from "./delivery-queue.ts";
import { caseRecipients, raiseAcknowledgement } from "./raise.ts";

/**
 * Nothing is silently undeliverable (docs/api-surface.md, Notices, Delivery failures; DocuSign's
 * named failures): a notice the mail provider bounced, blocked, or the person marked as spam, and
 * an emailed link not opened before it expired, each becomes a `delivery_failures` row, an event of
 * its own on the Case (`notice.<failure>`), an audit entry with the provider's words, and an
 * acknowledgement raised on the Case for the requester, or those who manage the Project's
 * Assignments, worded by the engine: "Rowan Reviewer's notice bounced." What each reader can do
 * is worded for them when it is read (delivery-notes.ts). Only a still open Assignment of an
 * active Case raises one; a failure on the notice of a raised acknowledgement is recorded and never
 * raised again, so a bad address cannot loop.
 */

/** The Organization and notice a reference names, or null for one OfRecord did not write. */
function referenceOf(reference: string | undefined) {
  const [organizationId, noticeId, ...rest] = (reference ?? "").split(":");
  return organizationId &&
    noticeId &&
    rest.length === 0 &&
    isRowId(organizationId) &&
    isRowId(noticeId)
    ? { organizationId, noticeId }
    : null;
}

/** One failure to record, of a notice or of a link not opened. */
interface Failure {
  assignmentId: string;
  actorId: string;
  failure: DeliveryFailureKind;
  /** Whether the address is gone for good (a hard bounce); false for a soft one and `unopened`. */
  permanent: boolean;
  notificationId: string | null;
  magicLinkId: string | null;
  said: string;
  at: Date;
}

/**
 * Raises the acknowledgement through `add-requirement` as the System, as a failed job's is, in a
 * savepoint so a refusal leaves the transaction usable; answers its id, or null when none was
 * raised: the Case ended, the Assignment closed, it was itself a raised acknowledgement, or no one
 * can be asked.
 */
async function raise(ctx: OperationContext, failureId: string, f: Failure): Promise<string | null> {
  const target = await one<{
    project_id: string;
    case_id: string;
    status: string;
    requirement_id: string;
    final_state: string | null;
    created_by_actor_id: string;
    requested_for_actor_id: string | null;
    person: string;
  }>(
    ctx.tx,
    sql`SELECT a.project_id, a.case_id, a.status, cr.requirement_id, c.final_state, c.created_by_actor_id, c.requested_for_actor_id,
               (SELECT display_name FROM actors WHERE id = ${f.actorId}) AS person
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          JOIN cases c ON c.id = a.case_id
         WHERE a.id = ${f.assignmentId}`,
  );
  if (target?.status !== "open" || target.final_state) return null;
  if (target.requirement_id.startsWith(DELIVERY_REQUIREMENT_PREFIX)) return null;
  const { assignees } = await caseRecipients(ctx, target, f.actorId);
  if (assignees.length === 0) return null;
  const sentence = deliveryFailure.sentence(
    f.failure,
    target.person ?? SOMEONE,
    undefined,
    f.permanent,
  );
  const loaded = await loadCase(ctx, { caseId: target.case_id });
  const name =
    evaluate(loaded.state, ctx.now).requirements.find((r) => r.id === target.requirement_id)
      ?.name ?? target.requirement_id;
  const id = `${DELIVERY_REQUIREMENT_PREFIX}${failureId}`;
  const raised = await raiseAcknowledgement(
    ctx,
    { caseId: target.case_id, projectId: target.project_id },
    {
      id,
      name: deliveryFailure.title(f.failure, name, target.person ?? SOMEONE),
      description: deliveryFailure.acknowledge,
      members: assignees.map((r) => r.email),
      // A nudge, not a gate: the bounced person's own Assignment already holds the case.
      nudge: true,
      reason: sentence,
    },
  );
  return raised ? id : null;
}

/**
 * Records one failure once: the row, its audit entry, its event on the Case, and the raised
 * acknowledgement. A second report of the same failure finds the row and adds nothing.
 */
async function recordFailure(ctx: OperationContext, f: Failure): Promise<boolean> {
  const assignment = await one<{ project_id: string; case_id: string; requirement_id: string }>(
    ctx.tx,
    sql`SELECT a.project_id, a.case_id, cr.requirement_id FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id WHERE a.id = ${f.assignmentId}`,
  );
  if (!assignment) return false;
  const known = await one(
    ctx.tx,
    f.notificationId
      ? sql`SELECT 1 FROM delivery_failures WHERE notification_id = ${f.notificationId} AND failure = ${f.failure}`
      : sql`SELECT 1 FROM delivery_failures WHERE assignment_id = ${f.assignmentId} AND actor_id = ${f.actorId} AND failure = 'unopened'`,
  );
  if (known) return false;
  const id = uuidv7();
  const raised = await raise(ctx, id, f);
  await ctx.tx.execute(
    sql`INSERT INTO delivery_failures (id, organization_id, project_id, case_id, assignment_id, notification_id, magic_link_id, actor_id, failure, permanent, raised_requirement_id, said, occurred_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${assignment.project_id}, ${assignment.case_id}, ${f.assignmentId}, ${f.notificationId}, ${f.magicLinkId}, ${f.actorId}, ${f.failure}, ${f.permanent}, ${raised}, ${f.said.slice(0, 500)}, ${f.at}, ${ctx.actor.id})`,
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "notice.undelivered",
    actorId: null,
    channel: "system",
    subjectKind: "delivery_failure",
    subjectId: id,
    affected: { actorId: f.actorId },
    detail: {
      failure: f.failure,
      permanent: f.permanent,
      said: f.said.slice(0, 500),
      recipient_actor_id: f.actorId,
      ...(f.notificationId ? { notification_id: f.notificationId } : {}),
      ...(raised ? { raised_requirement_id: raised } : {}),
    },
  });
  ctx.emit([
    {
      type: `notice.${f.failure}`,
      subjectId: id,
      projectId: assignment.project_id,
      caseId: assignment.case_id,
      payload: {
        case_id: assignment.case_id,
        assignment_id: f.assignmentId,
        requirement_id: assignment.requirement_id,
        actor_id: f.actorId,
        failure: f.failure,
        raised_requirement_id: raised,
      },
    },
  ]);
  return true;
}

/**
 * How a notice's failure was recorded already (runtime R1-3): `permanent` or `transient`, or null
 * when it was not. Read from its `notice.undelivered` audit entries, by the affected person's index,
 * as `recordFailureOnce` reads its own (jobs/record-failure.ts): a failure about an Assignment names
 * the notice in `notification_id`, one about none is the notice's own entry, and an escalation from
 * transient to permanent adds an entry of its own, since `delivery_failures` rows are never updated.
 * Read in the job that records it, so the check and the effect commit together; two jobs with one
 * key never run at once, so the second report's job runs after the first committed. An entry with
 * no `permanent` was a failure taken as permanent.
 */
async function recordedAs(
  ctx: OperationContext,
  notice: { id: string; actor_id: string },
  failure: DeliveryFailure,
): Promise<"permanent" | "transient" | null> {
  const found = await one<{ permanent: boolean | null }>(
    ctx.tx,
    sql`SELECT bool_or(COALESCE((detail->>'permanent')::boolean, true)) AS permanent FROM audit_events
         WHERE affected_actor_id = ${notice.actor_id} AND kind = 'notice.undelivered'
           AND detail->>'failure' = ${failure}
           AND (subject_id = ${notice.id} OR detail->>'notification_id' = ${notice.id})`,
  );
  if (found?.permanent == null) return null;
  return found.permanent ? "permanent" : "transient";
}

/** A notice's failure, as the provider reported it or refused it at `send`. */
export const recordDeliveryFailure = defineJobKind({
  name: RECORD_DELIVERY_FAILURE_JOB,
  failure: null,
  quiet: "A failure to record a notice's failure is audited: raising it would mail again.",
  payload: z.object({
    notification_id: z.string(),
    failure: z.enum(deliveryFailures),
    /** A job queued before the field existed was a failure taken as permanent. */
    permanent: z.boolean().default(true),
    said: z.string(),
    at: z.string(),
  }),
  key: failureKey,
  maxAttempts: 5,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const p = job.payload;
    const notice = await one<{ assignment_id: string | null; actor_id: string }>(
      ctx.tx,
      sql`SELECT assignment_id, actor_id FROM notifications WHERE id = ${p.notification_id}`,
    );
    if (!notice) return;
    // SNS delivers at least once: a report recorded before adds nothing, not even to the address,
    // unless it is permanent where the record was transient, as a soft bounce then a hard one.
    const before = await recordedAs(ctx, { id: p.notification_id, ...notice }, p.failure);
    if (before === "permanent" || (before === "transient" && !p.permanent)) return;
    // The address carries the failure, whatever the notice was about (addresses.ts).
    await markAddress(ctx, {
      actorId: notice.actor_id,
      state: p.failure,
      permanent: p.permanent,
      notificationId: p.notification_id,
      at: new Date(p.at),
    });
    // The failure stands recorded as transient: its escalation is audited, so a duplicate of this
    // report finds it permanent and leaves an address cleared meanwhile cleared.
    if (before === "transient") {
      const row = notice.assignment_id
        ? await one<{ id: string }>(
            ctx.tx,
            sql`SELECT id FROM delivery_failures WHERE notification_id = ${p.notification_id} AND failure = ${p.failure}
                 ORDER BY occurred_at, id LIMIT 1`,
          )
        : undefined;
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "notice.undelivered",
        actorId: null,
        channel: "system",
        subjectKind: row ? "delivery_failure" : "notification",
        subjectId: row?.id ?? p.notification_id,
        affected: { actorId: notice.actor_id },
        detail: {
          failure: p.failure,
          permanent: true,
          escalated: true,
          said: p.said.slice(0, 500),
          recipient_actor_id: notice.actor_id,
          notification_id: p.notification_id,
        },
      });
      return;
    }
    // A notice about no Assignment asks nothing of its person: its failure is audited alone.
    if (!notice.assignment_id) {
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "notice.undelivered",
        actorId: null,
        channel: "system",
        subjectKind: "notification",
        subjectId: p.notification_id,
        affected: { actorId: notice.actor_id },
        detail: {
          failure: p.failure,
          permanent: p.permanent,
          said: p.said.slice(0, 500),
          recipient_actor_id: notice.actor_id,
        },
      });
      return;
    }
    await recordFailure(ctx, {
      assignmentId: notice.assignment_id,
      actorId: notice.actor_id,
      failure: p.failure,
      permanent: p.permanent,
      notificationId: p.notification_id,
      magicLinkId: null,
      said: p.said,
      at: new Date(p.at),
    });
  },
});

/**
 * An emailed link checked when it expires: `unopened` when its page never opened, it
 * was never used, no later link to the same person for the Assignment opened, the person has not
 * read the Case since it was sent, and the Assignment is still open.
 */
export const checkNoticeOpened = defineJobKind({
  name: CHECK_NOTICE_OPENED_JOB,
  failure: null,
  quiet:
    "Whether a link was opened is bookkeeping about mail: telling an admin by mail would be mail about mail.",
  payload: z.object({ magic_link_id: z.string() }),
  key: openedKey,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const link = await one<{
      id: string;
      actor_id: string;
      assignment_id: string;
      created_at: Date;
    }>(
      ctx.tx,
      sql`SELECT l.id, l.actor_id, l.assignment_id, l.created_at FROM magic_links l
            JOIN assignments a ON a.id = l.assignment_id
           WHERE l.id = ${job.payload.magic_link_id} AND a.status = 'open'
             AND NOT EXISTS (SELECT 1 FROM magic_links o WHERE o.assignment_id = l.assignment_id AND o.actor_id = l.actor_id
                               AND o.created_at >= l.created_at AND (o.opened_at IS NOT NULL OR o.used_at IS NOT NULL))
             AND NOT EXISTS (SELECT 1 FROM case_reads r WHERE r.case_id = a.case_id AND r.actor_id = l.actor_id
                               AND r.updated_at >= l.created_at)`,
    );
    if (!link) return;
    await recordFailure(ctx, {
      assignmentId: link.assignment_id,
      actorId: link.actor_id,
      failure: "unopened",
      permanent: false,
      notificationId: null,
      magicLinkId: link.id,
      said: "The emailed link was not opened.",
      at: ctx.now,
    });
  },
});

/**
 * The provider's reports, from the API's `/hooks/email`: each names its notice by the reference
 * the message carried, read as that Organization's System, and is taken only when the notice was
 * sent as that provider message, so a stray or replayed report changes nothing. Each is recorded
 * by a job, keyed per notice and failure, which adds nothing for a failure recorded before, so a
 * provider's retry adds nothing, even once the first job has run. Answers how many it took. A
 * report can outrun the send's own record, which is written in a transaction after the provider
 * answers: one naming a notice still being sent is refused `unavailable` once the rest are taken,
 * so the API answers 503 and the provider sends it again (SNS retries a 5xx), when it matches.
 */
export async function recordDeliveryReports(
  db: Db,
  now: Date,
  reports: readonly DeliveryReport[],
): Promise<number> {
  let taken = 0;
  let inFlight = 0;
  for (const report of reports) {
    const named = referenceOf(report.reference);
    if (!named) continue;
    const { organizationId, noticeId } = named;
    const system = await withSession(db, { organizationId }, (tx) =>
      systemActorOf(tx, organizationId),
    );
    if (!system) continue;
    const scope = { organizationId, actorId: system.id, now };
    taken += await withSession(db, scope, async (tx) => {
      // One statement, so one snapshot: a send recorded meanwhile reads as sent, or as staged.
      const notice = await one<{ sent: boolean | null; staged: boolean }>(
        tx,
        sql`SELECT provider_message_id = ${report.providerMessageId} AS sent, sealed_message IS NOT NULL AS staged
              FROM notifications WHERE id = ${noticeId}`,
      );
      if (!notice?.sent) {
        // Staged and not yet settled as sent or dropped: its message may be the one reported.
        if (notice?.staged) inFlight += 1;
        return 0;
      }
      await enqueueFailure(tx, scope, {
        notification_id: noticeId,
        failure: report.failure,
        permanent: report.permanent,
        said: report.said,
        at: report.at.toISOString(),
      });
      return 1;
    });
  }
  if (inFlight > 0)
    throw new ServiceError("unavailable", "A report named a notice still being sent.");
  return taken;
}
