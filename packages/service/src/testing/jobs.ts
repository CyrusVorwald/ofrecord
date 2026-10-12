import { sql } from "drizzle-orm";
import { type ClaimedJob, enqueueAll, type JobSpec } from "../jobs/queue.ts";
import type { Scope } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";

/** A job row with its lease and outcome, for the queue and worker tests. */
export async function jobById(tx: Tx, id: string) {
  return one<
    ClaimedJob & {
      locked_at: Date | null;
      locked_by: string | null;
      last_error: string | null;
      completed_at: Date | null;
    }
  >(
    tx,
    sql`SELECT id, organization_id, kind, payload, key, run_at, attempts, created_by_actor_id, locked_at, locked_by, last_error, completed_at FROM jobs WHERE id = ${id}`,
  );
}

/** Inserts one job in the caller's transaction; null when its key already has a pending job. */
export const enqueue = async (tx: Tx, scope: Scope, job: JobSpec): Promise<string | null> =>
  (await enqueueAll(tx, scope, [job]))[0] ?? null;
