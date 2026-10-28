import { uuidv7 } from "@ofrecord/db/ids";
import type { emailAddressStates } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * Mail to one address, as the provider reported it (wave 5; docs/api-surface.md, Notices): an
 * address whose notice bounced, was blocked, or was marked as spam stays so until a notice is sent
 * to it again. While a permanent failure stands, or the third soft one in a row, reminders and
 * due-soon warnings to it are dropped, as AWS asks of a sender and as Linear and Slack stop mailing
 * a bouncing address; a notice that newly asks the person is still tried, so an address that
 * recovers is heard from.
 */
export type AddressState = (typeof emailAddressStates)[number];

/** The kinds a standing failure stops: the ones that chase, which would only fail again. */
const chasing = new Set(["reminder", "due_soon"]);

/**
 * Soft failures in a row before an address's chasing mail stops, as a hard bounce stops it at once:
 * a full mailbox usually clears, so one or two do not silence an address, but three in a row, each
 * already retried by the provider before it reported, are treated as failing (wave 5 fix phase;
 * as mailing services turn repeated soft bounces into suppression).
 */
const TRANSIENT_FAILURES_STOP = 3;

/**
 * How long after a soft failure the notice may go again unchanged: the provider already retried it
 * for hours before it reported (SES stops retrying a soft bounce only after its retry period), so an
 * immediate repeat would only fail again; an hour lets a full mailbox be emptied (wave 5 fix phase).
 */
export const SOFT_RETRY_WAIT_MS = 60 * 60_000;

/**
 * The standing failure of the address `address` (a SQL expression) names, as two columns: whether
 * a permanent one stands (`address_failing`, bounced or blocked for good), and when a soft one
 * stands, its time (`soft_failed_at`); neither when it is cleared or none was reported.
 */
export const addressStanding = (address: SQL) =>
  sql`EXISTS (SELECT 1 FROM email_addresses e WHERE e.address = lower(${address}) AND e.cleared_at IS NULL
                 AND e.permanent AND e.state IN ('bounced', 'blocked')) AS address_failing,
      (SELECT e.failed_at FROM email_addresses e WHERE e.address = lower(${address}) AND e.cleared_at IS NULL
          AND NOT e.permanent) AS soft_failed_at`;

/**
 * Records that mail to the person's address failed, by their address now. A permanent failure (a
 * hard bounce, a suppressed address, a complaint) stands as the address's state; a complaint
 * stands over a later bounce, since the person asked for no more mail, and a soft failure never
 * softens a permanent one. A soft failure counts one more in a row (`transient_failures`). A
 * cleared address starts again.
 */
export async function markAddress(
  ctx: OperationContext,
  input: {
    actorId: string;
    state: AddressState;
    permanent: boolean;
    notificationId: string;
    at: Date;
  },
): Promise<void> {
  const found = await one<{ email: string }>(
    ctx.tx,
    sql`SELECT email FROM members WHERE actor_id = ${input.actorId}
        UNION ALL SELECT email FROM external_participants WHERE actor_id = ${input.actorId} LIMIT 1`,
  );
  if (!found) return;
  const soft = input.permanent ? 0 : 1;
  // Standing: not cleared. A standing permanent failure keeps its state and stays permanent.
  const standingHard = sql`(email_addresses.cleared_at IS NULL AND email_addresses.permanent)`;
  await ctx.tx.execute(
    sql`INSERT INTO email_addresses (id, organization_id, address, state, failed_at, notification_id, permanent, transient_failures, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${found.email.toLowerCase()}, ${input.state}, ${input.at}, ${input.notificationId}, ${input.permanent}, ${soft}, ${ctx.actor.id})
        ON CONFLICT (organization_id, address) DO UPDATE SET
          state = CASE WHEN email_addresses.cleared_at IS NULL AND email_addresses.state = 'complained' THEN 'complained'
                       WHEN ${standingHard} AND NOT EXCLUDED.permanent THEN email_addresses.state
                       ELSE EXCLUDED.state END,
          permanent = EXCLUDED.permanent OR ${standingHard},
          transient_failures = CASE WHEN EXCLUDED.permanent THEN 0
                                    WHEN email_addresses.cleared_at IS NULL THEN email_addresses.transient_failures + 1
                                    ELSE 1 END,
          failed_at = EXCLUDED.failed_at, notification_id = EXCLUDED.notification_id,
          cleared_at = NULL, cleared_by_actor_id = NULL`,
  );
}

/** Whether a notice of `kind` to `address` is dropped while the address's failure stands. */
export async function addressSuppresses(tx: Tx, address: string, kind: string): Promise<boolean> {
  if (!chasing.has(kind)) return false;
  const standing = await one(
    tx,
    sql`SELECT 1 FROM email_addresses WHERE address = ${address.toLowerCase()} AND cleared_at IS NULL
          AND (permanent OR transient_failures >= ${TRANSIENT_FAILURES_STOP})`,
  );
  return Boolean(standing);
}

/** Clears an address's standing failure, by the person who sends to it again. */
export async function clearAddress(ctx: OperationContext, address: string): Promise<void> {
  await ctx.tx.execute(
    sql`UPDATE email_addresses SET cleared_at = ${ctx.now}, cleared_by_actor_id = ${ctx.actor.id}
         WHERE address = ${address.toLowerCase()} AND cleared_at IS NULL`,
  );
}
