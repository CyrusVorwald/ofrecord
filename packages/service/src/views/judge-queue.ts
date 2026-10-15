import { sql } from "drizzle-orm";
import { enqueue, PRIORITY } from "../jobs/queue.ts";
import { asSystem } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";

/** The job that judges a change against the subscriptions to Views (judge.ts). */
export const JUDGE_SUBSCRIPTIONS_JOB = "views-judge-subscriptions";

/**
 * Queues the judging of the Cases and Records a transaction changed against every subscription to
 * a View, at the instant they changed; `writeEvents` calls it as its events are written. Queued
 * only while the Organization has a subscription, read as the System, which reads every one.
 */
export async function queueJudgement(
  tx: Tx,
  scope: Scope,
  changed: { caseIds: readonly string[]; recordIds: readonly string[] },
): Promise<void> {
  if (changed.caseIds.length === 0 && changed.recordIds.length === 0) return;
  const any = await asSystem(tx, scope, (sys) =>
    one<{ yes: boolean }>(sys, sql`SELECT EXISTS (SELECT 1 FROM view_subscriptions) AS yes`),
  );
  if (!any?.yes) return;
  await enqueue(tx, scope, {
    kind: JUDGE_SUBSCRIPTIONS_JOB,
    priority: PRIORITY.background,
    payload: {
      case_ids: [...changed.caseIds],
      record_ids: [...changed.recordIds],
      at: scope.now.toISOString(),
    },
  });
}
