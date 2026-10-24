import { sql } from "drizzle-orm";
import type { ClaimedJob } from "../jobs/queue.ts";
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

// The queue's own, for a test that has always read it from here (notifications.test.ts).
export { enqueue } from "../jobs/queue.ts";
