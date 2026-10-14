import { sql } from "drizzle-orm";
import { enqueue } from "../jobs/queue.ts";
import type { Scope } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** The job that reads the change feed for webhooks and callbacks (dispatch.ts). */
export const DISPATCH_JOB = "webhooks-dispatch";

/**
 * Queues the dispatch when a transaction wrote events the Organization's webhooks or a Case's
 * callback may hear of; `writeEvents` calls it as its events are written. No job key, so a change
 * committed while a dispatch runs is never swallowed; the row locks the dispatch takes keep two
 * runs from sending one event twice.
 */
export async function queueDispatch(
  tx: Tx,
  scope: Scope,
  caseIds: readonly string[],
): Promise<void> {
  const wanted = await one<{ yes: boolean }>(
    tx,
    sql`SELECT EXISTS (SELECT 1 FROM webhooks WHERE status = 'active' AND deleted_at IS NULL)
            OR EXISTS (SELECT 1 FROM case_callbacks WHERE ended_at IS NULL AND case_id = ANY(${uuidArray([...caseIds])})) AS yes`,
  );
  if (wanted?.yes) await enqueue(tx, scope, { kind: DISPATCH_JOB, payload: {} });
}
