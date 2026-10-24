import { sql } from "drizzle-orm";
import { idsOf, type PurgeBatch } from "../sql.ts";

/**
 * What the worker clears of imports (wave 7, OR-7; review S7): a draft no one touched for 30 days
 * goes, file and all, as unsent words do; an applied import's copy of its file is emptied once its
 * Undo is over, since its records hold the values and their own retention and holds govern them,
 * and the import keeps what each row did and who imported it. Each runs a batch at a time.
 */
export const purgeImports: PurgeBatch[] = [
  (limit) =>
    sql`DELETE FROM import_jobs WHERE id IN (${idsOf(
      "import_jobs",
      sql`status = 'draft' AND updated_at < now() - interval '30 days'`,
      "updated_at",
      limit,
    )})`,
  (limit) =>
    sql`UPDATE import_jobs SET rows = '[]'::jsonb WHERE id IN (${idsOf(
      "import_jobs",
      sql`status <> 'draft' AND undo_until < now() AND rows <> '[]'::jsonb`,
      "undo_until",
      limit,
    )})`,
];
