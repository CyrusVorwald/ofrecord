import { sql } from "drizzle-orm";
import type { Tx } from "../session/index.ts";

/**
 * What the worker clears of imports (wave 7, OR-7; review S7): a draft no one touched for 30 days
 * goes, file and all, as unsent words do; an applied import's copy of its file is emptied once its
 * Undo is over, since its records hold the values and their own retention and holds govern them,
 * and the import keeps what each row did and who imported it. Answers how many it cleared.
 */
export async function purgeImports(tx: Tx): Promise<number> {
  const drafts = await tx.execute(
    sql`DELETE FROM import_jobs WHERE status = 'draft' AND updated_at < now() - interval '30 days'`,
  );
  const emptied = await tx.execute(
    sql`UPDATE import_jobs SET rows = '[]'::jsonb
         WHERE status <> 'draft' AND undo_until < now() AND rows <> '[]'::jsonb`,
  );
  return (drafts.rowCount ?? 0) + (emptied.rowCount ?? 0);
}
