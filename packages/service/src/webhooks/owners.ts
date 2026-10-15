import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A removed Member's webhooks stop (static review B14): a webhook delivers what its owner reads, and
 * a removed Member reads nothing, so each is turned off, `owner_removed`, with what waited to be
 * sent; an administrator may turn one on again, which then delivers what they read. Answers the
 * webhooks turned off.
 */
export async function turnOffWebhooksOf(tx: Tx, actorId: string, now: Date): Promise<string[]> {
  const off = await rows<{ id: string }>(
    tx,
    sql`UPDATE webhooks SET status = 'disabled', disabled_reason = 'owner_removed', disabled_at = ${now}
         WHERE owner_actor_id = ${actorId} AND status = 'active' AND deleted_at IS NULL RETURNING id`,
  );
  const ids = off.map((w) => w.id);
  if (ids.length)
    await tx.execute(
      sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL
           WHERE webhook_id = ANY(${uuidArray(ids)}) AND status = 'pending'`,
    );
  return ids;
}
