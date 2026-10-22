import { sql } from "drizzle-orm";
import { enqueue } from "../jobs/queue.ts";
import { asSystem } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** The job that reads the change feed for webhooks and callbacks (dispatch.ts). */
export const DISPATCH_JOB = "webhooks-dispatch";

/**
 * Queues the dispatch when a transaction wrote events the Organization's webhooks or a Case's
 * callback may hear of; `writeEvents` calls it as its events are written. Keyed per Organization
 * while it waits (`keyMode: "waiting"`, graphile-worker's replace mode), so a burst of writes runs
 * one dispatch, and a change committed while one runs queues the next, which reads it; the row
 * locks the dispatch takes keep two runs from sending one event twice.
 */
export async function queueDispatch(
  tx: Tx,
  scope: Scope,
  caseIds: readonly string[],
): Promise<void> {
  // Read as the System: the writer may read neither the webhooks, which are their owners', nor
  // the callbacks on a Case it acted on, as an outside participant's decision (static review B3).
  const wanted = await asSystem(tx, scope, (sys) =>
    one<{ yes: boolean }>(
      sys,
      sql`SELECT EXISTS (SELECT 1 FROM webhooks WHERE status = 'active' AND deleted_at IS NULL)
              OR EXISTS (SELECT 1 FROM case_callbacks WHERE ended_at IS NULL AND case_id = ANY(${uuidArray([...caseIds])})) AS yes`,
    ),
  );
  if (wanted?.yes)
    await enqueue(tx, scope, {
      kind: DISPATCH_JOB,
      payload: {},
      key: DISPATCH_JOB,
      keyMode: "waiting",
    });
}
