import { type SQL, sql } from "drizzle-orm";
import { exactlyOne, type Tx } from "./session/index.ts";

/**
 * Versioned entities (Forms, Processes, Policies, Documents) number their versions per parent. The
 * parent row is locked first so two saves cannot take the same number; the caller inserts the
 * version and moves its own pointer with an UPDATE.
 */
export async function nextVersionNumber(
  tx: Tx,
  parent: { table: SQL; id: string },
  versions: { table: SQL; parentColumn: SQL },
): Promise<number> {
  await tx.execute(sql`SELECT id FROM ${parent.table} WHERE id = ${parent.id} FOR UPDATE`);
  const last = await exactlyOne<{ n: number }>(
    tx,
    sql`SELECT COALESCE(MAX(version_number), 0)::int AS n FROM ${versions.table} WHERE ${versions.parentColumn} = ${parent.id}`,
    "version number",
  );
  return last.n + 1;
}
