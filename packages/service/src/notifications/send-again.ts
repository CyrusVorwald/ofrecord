import { formatInstant } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { invalid, notFound, ServiceError } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { addressStanding, clearAddress, SOFT_RETRY_WAIT_MS } from "./addresses.ts";
import { createNotice } from "./index.ts";

/**
 * Sending an Assignment's notice again after its delivery failed (wave 5; docs/api-surface.md,
 * Notices), as DocuSign corrects a recipient and resends: whoever manages the Project's assignments
 * sends the notice again with a new link, to the person's address, or for an External Participant
 * to a corrected address that replaces theirs. It clears the address's standing failure, so its
 * reminders resume, and is audited; the acknowledgement the failure raised stays for the person
 * to tick once it is sorted out. A Member's address comes from their invitation, so it is not
 * changed here, and one that still bounces is not sent to again; a person who marked the notice as
 * spam is asked another way first.
 */

interface FailureRow {
  id: string;
  assignment_id: string;
  actor_id: string;
  failure: string;
  status: string;
  kind: string;
  disabled: boolean;
  member_email: string | null;
  participant_email: string | null;
  /** The person's address stands bounced or blocked for good (`addresses.ts`). */
  address_failing: boolean;
  /** When a soft failure of the person's address stands, its time. */
  soft_failed_at: Date | null;
}

const loadFailure = (
  ctx: OperationContext,
  input: { case_id: string; delivery_failure_id: string },
) =>
  one<FailureRow>(
    ctx.tx,
    sql`SELECT df.id, df.assignment_id, df.actor_id, df.failure, a.status, ac.kind, ac.disabled_at IS NOT NULL AS disabled,
               m.email AS member_email, ep.email AS participant_email,
               ${addressStanding(sql`COALESCE(ep.email, m.email)`)}
          FROM delivery_failures df
          JOIN assignments a ON a.id = df.assignment_id
          JOIN actors ac ON ac.id = df.actor_id
          LEFT JOIN members m ON m.actor_id = df.actor_id
          LEFT JOIN external_participants ep ON ep.actor_id = df.actor_id
         WHERE df.id = ${input.delivery_failure_id} AND df.case_id = ${input.case_id}`,
  );

/**
 * Why a failure's notice may not go again, in the words the person is told; null when it may. Each
 * is the state of things, not the request's shape, so it is a conflict (409). An address that still
 * bounces or is blocked is never sent to unchanged, as AWS asks of a sender after a hard bounce: a
 * party's is corrected first, and a Member's, which comes from their invitation, waits for that. A
 * soft failure goes again unchanged, after the wait `SOFT_RETRY_WAIT_MS` names.
 */
function refusalOf(f: FailureRow, correcting: boolean, now: Date): string | null {
  if (f.failure === "complained")
    return "They marked the notice as spam. Ask them another way before sending it again.";
  if (f.status !== "open") return "This assignment is closed, so there is nothing to send again.";
  if (f.disabled) return "This person is disabled, so nothing can be sent to them.";
  if (f.address_failing && !correcting)
    return f.participant_email === null
      ? "Their address still bounces. Check it with them, then invite them at the right one, or reassign."
      : "Their address still bounces. Check it with them and correct it, or reassign.";
  // A soft failure (a full mailbox) goes again unchanged once the provider's retries have had time.
  const after = f.soft_failed_at ? f.soft_failed_at.getTime() + SOFT_RETRY_WAIT_MS : 0;
  if (!correcting && after > now.getTime())
    return `Their notice could not be delivered for now. Send it again after ${formatInstant(new Date(after))}, or reassign.`;
  return null;
}

/** Whether the request gives an address other than the one the person has. */
const correcting = (f: FailureRow, given: string | undefined) => {
  const wanted = given?.trim().toLowerCase();
  return Boolean(wanted) && wanted !== (f.participant_email ?? f.member_email ?? "").toLowerCase();
};

/** The address it goes to, correcting an External Participant's when another is given. */
async function addressOf(
  ctx: OperationContext,
  f: FailureRow,
  given: string | undefined,
): Promise<{ address: string; changed: boolean }> {
  const current = (f.participant_email ?? f.member_email ?? "").toLowerCase();
  const wanted = given?.trim().toLowerCase();
  if (!wanted || wanted === current) return { address: current, changed: false };
  if (f.participant_email === null)
    throw invalid(
      "A member's address comes from their invitation. Invite them at the right address, or reassign.",
    );
  const taken = await one(
    ctx.tx,
    sql`SELECT 1 FROM external_participants WHERE lower(email) = ${wanted} AND actor_id <> ${f.actor_id}
        UNION ALL SELECT 1 FROM members WHERE lower(email) = ${wanted} LIMIT 1`,
  );
  if (taken)
    throw new ServiceError("conflict", "That address belongs to someone else in the organization.");
  await ctx.tx.execute(
    sql`UPDATE external_participants SET email = ${wanted} WHERE actor_id = ${f.actor_id}`,
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "external_participant.address_corrected",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "actor",
    subjectId: f.actor_id,
    affected: { actorId: f.actor_id },
    detail: { from: current, to: wanted, delivery_failure_id: f.id },
  });
  return { address: wanted, changed: true };
}

const sendNoticeAgain = implement(contracts.sendNoticeAgain, {
  scope: "project",
  async handler(ctx, input) {
    const f = await loadFailure(ctx, input);
    if (!f) throw notFound("That delivery failure was not found.");
    const refusal = refusalOf(f, correcting(f, input.email), ctx.now);
    if (refusal) throw new ServiceError("conflict", refusal);
    const { address, changed } = await addressOf(ctx, f, input.email);
    await clearAddress(ctx, address);
    const notificationId = await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "resent",
      key: `sent-again:${f.id}:${ctx.now.toISOString()}`,
      actorId: f.actor_id,
      projectId: input.project_id,
      caseId: input.case_id,
      assignmentId: f.assignment_id,
      detail: { sent_again: true, delivery_failure_id: f.id },
    });
    if (!notificationId) throw invalid("The notice could not be sent again.");
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "notice.sent_again",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "delivery_failure",
      subjectId: f.id,
      affected: { actorId: f.actor_id },
      detail: {
        notification_id: notificationId,
        assignment_id: f.assignment_id,
        recipient_actor_id: f.actor_id,
        address_changed: changed,
      },
    });
    return { notification_id: notificationId, address, address_changed: changed };
  },
});

export const sendAgainOperations = [sendNoticeAgain];
