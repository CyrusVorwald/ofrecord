import { type SQL, sql } from "drizzle-orm";
import { one, type Tx } from "./session/index.ts";

/**
 * Versioned entities (Forms, Processes, Policies, Documents) number their versions per parent. The
 * parent row is locked first so two saves cannot take the same number; the caller inserts the
 * version and then moves the pointer.
 */
export async function nextVersionNumber(
  tx: Tx,
  parent: { table: SQL; id: string },
  versions: { table: SQL; parentColumn: SQL },
): Promise<number> {
  await tx.execute(sql`SELECT id FROM ${parent.table} WHERE id = ${parent.id} FOR UPDATE`);
  const last = await one<{ n: number }>(
    tx,
    sql`SELECT COALESCE(MAX(version_number), 0)::int AS n FROM ${versions.table} WHERE ${versions.parentColumn} = ${parent.id}`,
  );
  return (last?.n ?? 0) + 1;
}

export async function setCurrentVersion(
  tx: Tx,
  parent: { table: SQL; id: string },
  versionId: string,
): Promise<void> {
  await tx.execute(
    sql`UPDATE ${parent.table} SET current_version_id = ${versionId} WHERE id = ${parent.id}`,
  );
}
