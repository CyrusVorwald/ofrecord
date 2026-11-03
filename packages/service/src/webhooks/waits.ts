import type { Db } from "@ofrecord/db";
import { type SQL, sql } from "drizzle-orm";
import { rows, type Tx, withSession } from "../session/index.ts";

/** Why a callback's wait ended (`case_callbacks.end_reason`). */
type EndReason = "case_ended" | "expired" | "cancelled" | "receiver_ended" | "uninstalled";

/**
 * Ends the waits `where` names that are still live, once: a second end, such as a cancel racing the
 * Case's end, changes nothing, so its reason and its message are never sent after another's.
 * Answers the waits it ended. The caller queues the message the end sends, if any, then calls
 * `forgetIfDone`, so a wait whose end sends nothing forgets its address at once, whichever way it
 * ended (docs/security.md: forgotten once the wait is over and its last message settled).
 */
export async function endWaits(
  tx: Tx,
  where: SQL,
  reason: EndReason,
  now: Date,
): Promise<{ id: string; case_id: string }[]> {
  return rows<{ id: string; case_id: string }>(
    tx,
    sql`UPDATE case_callbacks SET ended_at = ${now}, end_reason = ${reason}
         WHERE ${where} AND ended_at IS NULL RETURNING id, case_id`,
  );
}

/**
 * Forgets a callback's address once its wait is over and none of its messages waits to be sent,
 * as ADR 0014 says OfRecord does after the final message (static review B8). A message queued as
 * the wait ends keeps it until that message settles, which calls this again.
 */
export async function forgetIfDone(tx: Tx, callbackId: string): Promise<void> {
  await tx.execute(
    sql`UPDATE case_callbacks SET url_sealed = NULL
         WHERE id = ${callbackId} AND ended_at IS NOT NULL AND url_sealed IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM webhook_deliveries WHERE case_callback_id = ${callbackId} AND status = 'pending')`,
  );
}

/**
 * Ends every wait past its expiry, as the System of each Organization that has one, which alone
 * may change a callback: run by the worker's maintenance, so a quiet Case's expired wait ends and
 * forgets its address without waiting for an event (service D-1). The worker reads which
 * Organizations have a wait expired by the database's clock, so an Organization with none opens
 * no transaction (svc-infra review O-1). Expiry is the database's clock, as for every worker
 * expiry: under the dev clock offset, a wait the app's clock has passed ends once the database's
 * passes it too (PR 2's diff review, N5). Answers how many it ended.
 */
export async function endExpiredWaits(
  db: Db,
  now: Date,
  onError: (error: unknown) => void,
  /** Ends the loop between Organizations once the worker stops (runtime audit R1-15). */
  signal?: AbortSignal,
): Promise<number> {
  const organizations = await withSession(db, { worker: true }, (tx) =>
    rows<{ id: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.system_actor_id FROM organizations o
           WHERE o.id IN (SELECT c.organization_id FROM case_callbacks c
                           WHERE c.ended_at IS NULL AND c.expires_at <= ${now})
           ORDER BY o.id`,
    ),
  );
  let ended = 0;
  for (const o of organizations) {
    if (signal?.aborted) break;
    const session = { organizationId: o.id, actorId: o.system_actor_id };
    ended += await withSession(db, session, async (tx) => {
      const expired = await endWaits(tx, sql`expires_at <= ${now}`, "expired", now);
      for (const c of expired) await forgetIfDone(tx, c.id);
      return expired.length;
    }).catch((error: unknown) => {
      onError(error);
      return 0;
    });
  }
  return ended;
}
