import type { RefusalCode } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { notFound, refused } from "./errors.ts";
import { exactlyOne, one, type Tx } from "./session/index.ts";

/** A versioned entity's versions: their table and the column naming the parent. */
interface Versions {
  table: SQL;
  parentColumn: SQL;
}

/**
 * Versioned entities (Forms, Processes, Policies, Documents) number their versions per parent. The
 * parent row is locked first so two saves cannot take the same number; the caller inserts the
 * version and moves its own pointer with an UPDATE.
 */
export async function nextVersionNumber(
  tx: Tx,
  parent: { table: SQL; id: string },
  versions: Versions,
): Promise<number> {
  await tx.execute(sql`SELECT id FROM ${parent.table} WHERE id = ${parent.id} FOR UPDATE`);
  const last = await exactlyOne<{ n: number }>(
    tx,
    sql`SELECT COALESCE(MAX(version_number), 0)::int AS n FROM ${versions.table} WHERE ${versions.parentColumn} = ${parent.id}`,
    "version number",
  );
  return last.n + 1;
}

/**
 * Locks the parent row and answers its current version's id and the next version number, refusing
 * a save whose `base`, the
 * version it was edited from (null for none), is no longer that version, so of two saves from one
 * base one wins (DECISIONS.md, a save names the version it was edited from). A version of another
 * parent is `missing`; with no base named, nothing is refused, but the lock is still taken, so the
 * caller reads what it replaces under it.
 */
export async function refuseStaleBase(
  tx: Tx,
  parent: { table: SQL; id: string; name: string },
  versions: Versions,
  base: string | null | undefined,
  refusal: { code: RefusalCode; missing: string },
): Promise<{ current: string | null; next: number }> {
  if (
    base != null &&
    !(await one(
      tx,
      sql`SELECT 1 FROM ${versions.table} WHERE id = ${base} AND ${versions.parentColumn} = ${parent.id}`,
    ))
  )
    throw notFound(refusal.missing);
  // The current version is read after the lock, so a save that waited on it sees the version the
  // save before it made.
  const next = await nextVersionNumber(tx, parent, versions);
  const locked = await one<{ id: string | null }>(
    tx,
    sql`SELECT current_version_id AS id FROM ${parent.table} WHERE id = ${parent.id}`,
  );
  if (base === undefined || !locked?.id || locked.id === base)
    return { current: locked?.id ?? null, next };
  const current = await one<{ n: number }>(
    tx,
    sql`SELECT version_number AS n FROM ${versions.table} WHERE id = ${locked.id}`,
  );
  throw refused({
    code: refusal.code,
    message: `Version ${current?.n} of ${parent.name} was saved after the version you edited. Your changes were not saved.`,
  });
}
