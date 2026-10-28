import { sql } from "drizzle-orm";
import { enqueue, PRIORITY } from "../jobs/queue.ts";
import type { EventFollower } from "../registry/definition.ts";

/** The job that judges a change against the subscriptions to Views (judge.ts). */
export const JUDGE_SUBSCRIPTIONS_JOB = "views-judge-subscriptions";

/**
 * Queues the judging of the Cases and Records a transaction changed against every subscription to
 * a View, at the instant they changed: `writeEvents` asks `wanted` as the System, which reads every
 * subscription, so it is queued only while the Organization has one.
 */
export const judgementFollower: EventFollower = {
  wanted: (change) =>
    change.caseIds.length === 0 && change.recordIds.length === 0
      ? null
      : sql`EXISTS (SELECT 1 FROM view_subscriptions)`,
  queue: async (tx, scope, change) => {
    await enqueue(tx, scope, {
      kind: JUDGE_SUBSCRIPTIONS_JOB,
      priority: PRIORITY.background,
      payload: {
        case_ids: [...change.caseIds],
        record_ids: [...change.recordIds],
        at: scope.now.toISOString(),
      },
    });
  },
};
