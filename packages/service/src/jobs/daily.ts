import type { Db } from "@ofrecord/db";
import { sql } from "drizzle-orm";
import type { Scope } from "../scope.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { tryLockTx } from "../sql.ts";

/**
 * Enqueues the Organization's job keyed `key` unless one was made in the last day, in one
 * transaction that first takes the key's lock without waiting (runtime audit R1-15). Every
 * replica's maintenance runs this; a pass that finds the lock held leaves the Organization to the
 * pass holding it, which is enqueueing the same job, and a pass after it commits sees its job. So
 * the check and the enqueue are one step, as graphile-worker's cron records each run it starts.
 */
export const enqueueOncePerDay = (
  db: Db,
  scope: Scope,
  key: string,
  enqueue: (tx: Tx) => Promise<unknown>,
): Promise<void> =>
  withSession(db, scope, async (tx) => {
    if (!(await tryLockTx(tx, "daily-job", `${scope.organizationId}:${key}`))) return;
    const made = await one(
      tx,
      sql`SELECT 1 FROM jobs WHERE organization_id = ${scope.organizationId} AND key = ${key}
            AND created_at > now() - interval '1 day' LIMIT 1`,
    );
    if (!made) await enqueue(tx);
  });
