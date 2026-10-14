import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * Mail to one address, as the provider reported it (wave 5; docs/api-surface.md, Notices): an
 * address whose notice bounced, was blocked, or was marked as spam stays so until a notice is sent
 * to it again. Meanwhile reminders and due-soon warnings to it are dropped, as AWS asks of a sender
 * and as Linear and Slack stop mailing a bouncing address; a notice that newly asks the person is
 * still tried, so an address that recovers is heard from.
 */
export type AddressState = "bounced" | "blocked" | "complained";

/** The kinds a standing failure stops: the ones that chase, which would only fail again. */
const chasing = new Set(["reminder", "due_soon"]);

/**
 * Records that mail to the person's address failed, by their address now: a complaint stands over a
 * later bounce or block, since the person asked for no more mail. A cleared address fails again.
 */
export async function markAddress(
  ctx: OperationContext,
  input: { actorId: string; state: AddressState; notificationId: string; at: Date },
): Promise<void> {
  const found = await one<{ email: string }>(
    ctx.tx,
    sql`SELECT email FROM members WHERE actor_id = ${input.actorId}
        UNION ALL SELECT email FROM external_participants WHERE actor_id = ${input.actorId} LIMIT 1`,
  );
  if (!found) return;
  await ctx.tx.execute(
    sql`INSERT INTO email_addresses (id, organization_id, address, state, failed_at, notification_id, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${found.email.toLowerCase()}, ${input.state}, ${input.at}, ${input.notificationId}, ${ctx.actor.id})
        ON CONFLICT (organization_id, address) DO UPDATE SET
          state = CASE WHEN email_addresses.cleared_at IS NULL AND email_addresses.state = 'complained'
                       THEN 'complained' ELSE EXCLUDED.state END,
          failed_at = EXCLUDED.failed_at, notification_id = EXCLUDED.notification_id,
          cleared_at = NULL, cleared_by_actor_id = NULL`,
  );
}

/** Whether a notice of `kind` to `address` is dropped while the address's failure stands. */
export async function addressSuppresses(tx: Tx, address: string, kind: string): Promise<boolean> {
  if (!chasing.has(kind)) return false;
  const standing = await one(
    tx,
    sql`SELECT 1 FROM email_addresses WHERE address = ${address.toLowerCase()} AND cleared_at IS NULL`,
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
