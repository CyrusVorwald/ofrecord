import { formatInstant } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { inFlight, invalid, notFound, ServiceError } from "../errors.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import { addressStanding, clearAddress } from "./addresses.ts";
import { resendStanding } from "./delivery-notes.ts";
import { createNotice, noticeKey } from "./index.ts";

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
  const standing = resendStanding({ ...f, participant: f.participant_email !== null }, now);
  if (standing.may === "never")
    return "They marked the notice as spam. Ask them another way before sending it again.";
  if (f.status !== "open") return "This assignment is closed, so there is nothing to send again.";
  if (f.disabled) return "This person is disabled, so nothing can be sent to them.";
  if (correcting) return null;
  if (standing.may === "invite")
    return "Their address still bounces. Check it with them, then invite them at the right one, or reassign.";
  if (standing.may === "correct")
    return "Their address still bounces. Check it with them and correct it, or reassign.";
  // A soft failure (a full mailbox) goes again unchanged once the provider's retries have had time.
  if (standing.may === "later")
    return `Their notice could not be delivered for now. Send it again after ${formatInstant(standing.after)}, or reassign.`;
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
  // The lock both invitations take, so no one is invited at the address while it changes here.
  await lockTx(ctx.tx, "participants", ctx.session.organizationId);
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

/**
 * How many of a failure's notices sent again have gone, sent or dropped, which keys the next: a
 * second request while one still waits, from a second tab or a second manager, keys the same notice
 * and is answered with it, as a request repeated with its Idempotency-Key is replayed; one after it
 * went is sent again. Read as the System, since a notice is its recipient's alone.
 */
const resendsGone = async (ctx: OperationContext, failureId: string) =>
  Number(
    (
      await asSystem(ctx.tx, scopeOf(ctx), (inner) =>
        one<{ n: string }>(
          inner,
          sql`SELECT count(*) AS n FROM notifications
               WHERE kind = 'resent' AND detail->>'delivery_failure_id' = ${failureId}
                 AND (sent_at IS NOT NULL OR dropped_at IS NOT NULL)`,
        ),
      )
    )?.n ?? 0,
  );

/**
 * The notice `key` names, read as the System, and whether it has gone. It is always found: the
 * insert that met the key waited for the notice's own transaction to commit.
 */
const noticeKeyed = async (ctx: OperationContext, key: string) => {
  const found = await asSystem(ctx.tx, scopeOf(ctx), (inner) =>
    one<{ id: string; gone: boolean }>(
      inner,
      sql`SELECT id, (sent_at IS NOT NULL OR dropped_at IS NOT NULL) AS gone
            FROM notifications WHERE key = ${key}`,
    ),
  );
  if (!found) throw inFlight();
  return found;
};

const sendNoticeAgain = implement(contracts.sendNoticeAgain, {
  scope: "project",
  async handler(ctx, input) {
    const f = await loadFailure(ctx, input);
    if (!f) throw notFound("That delivery failure was not found.");
    const refusal = refusalOf(f, correcting(f, input.email), ctx.now);
    if (refusal) throw new ServiceError("conflict", refusal);
    const { address, changed } = await addressOf(ctx, f, input.email);
    await clearAddress(ctx, address);
    let notificationId: string | null = null;
    for (let gone = await resendsGone(ctx, f.id); ; gone++) {
      const key = noticeKey.sentAgain(f.id, gone);
      notificationId = await createNotice(ctx.tx, scopeOf(ctx), {
        kind: "resent",
        key,
        actorId: f.actor_id,
        projectId: input.project_id,
        caseId: input.case_id,
        assignmentId: f.assignment_id,
        detail: { sent_again: true, delivery_failure_id: f.id },
      });
      if (notificationId) break;
      // Asked again while its notice still waits: that notice is the answer, and nothing more
      // goes. One that went after this request counted them is passed, and the next key sends.
      const keyed = await noticeKeyed(ctx, key);
      if (!keyed.gone) return { notification_id: keyed.id, address, address_changed: changed };
    }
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
