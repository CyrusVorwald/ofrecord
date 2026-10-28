import { sql } from "drizzle-orm";
import { idsOf, type PurgeBatch } from "../sql.ts";

/**
 * What the worker clears of imports (wave 7, OR-7; review S7): a draft no one touched for 30 days
 * goes, file and all, as unsent words do, and one its importer discarded a day after; an applied import's copy of its file is emptied once its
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
  // A draft its importer discarded goes a day after, its Undo long past (owner, 28 October).
  (limit) =>
    sql`DELETE FROM import_jobs WHERE id IN (${idsOf(
      "import_jobs",
      sql`status = 'draft' AND discarded_at < now() - interval '1 day'`,
      "discarded_at",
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
