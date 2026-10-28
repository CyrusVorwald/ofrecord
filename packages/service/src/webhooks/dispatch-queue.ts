import { sql } from "drizzle-orm";
import { enqueue } from "../jobs/queue.ts";
import type { EventFollower } from "../registry/definition.ts";
import { uuidArray } from "../sql.ts";

/** The job that reads the change feed for webhooks and callbacks (dispatch.ts). */
export const DISPATCH_JOB = "webhooks-dispatch";

/**
 * Queues the dispatch when a transaction wrote events the Organization's webhooks or a Case's
 * callback may hear of: `writeEvents` asks `wanted` as the System, since the writer may read
 * neither the webhooks, which are their owners', nor the callbacks on a Case it acted on, as an
 * outside participant's decision (static review B3). A logged try at a delivery is sent to no
 * webhook (dispatch.ts), so a transaction that wrote only those wants none. Keyed per
 * Organization while it waits (`keyMode: "waiting"`, graphile-worker's replace mode), so a burst of
 * writes runs one dispatch, and a change committed while one runs queues the next, which reads it;
 * the row locks the dispatch takes keep two runs from sending one event twice.
 */
export const dispatchFollower: EventFollower = {
  wanted: (change) =>
    change.deliverable
      ? sql`EXISTS (SELECT 1 FROM webhooks WHERE status = 'active' AND deleted_at IS NULL)
              OR EXISTS (SELECT 1 FROM case_callbacks WHERE ended_at IS NULL AND case_id = ANY(${uuidArray([...change.caseIds])}))`
      : null,
  queue: async (tx, scope) => {
    await enqueue(tx, scope, {
      kind: DISPATCH_JOB,
      payload: {},
      key: DISPATCH_JOB,
      keyMode: "waiting",
    });
  },
};
