import type { Db } from "@ofrecord/db";
import type { PermissionName } from "@ofrecord/schemas/lists";
import { type SQL, sql } from "drizzle-orm";
import { rows, type Tx, withSession } from "./session/index.ts";

/** An array as one parameter; node-postgres sends a JS array as a Postgres array literal. */
const array = (type: "text" | "uuid") => (values: readonly string[]) =>
  sql`${sql.param(values)}::${sql.raw(type)}[]`;
export const textArray = array("text");
export const uuidArray = array("uuid");

/** The Projects the session's Actor may see, as a predicate on a `projects` row. */
export const visibleProject = sql`id = ANY((SELECT visible_project_ids())::uuid[])`;

export const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

/**
 * An ILIKE pattern that finds `text` anywhere, a `%`, `_`, or backslash typed kept literal: the
 * search `list-cases` and `list-records` take as `q`.
 */
export const containing = (text: string) => `%${literal(text)}%`;

/** An ILIKE pattern that finds `text` at the start, as `containing` keeps it literal. */
export const startingWith = (text: string) => `${literal(text)}%`;

/** `text` with each `%`, `_`, and backslash escaped for ILIKE. */
const literal = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * A definition list's rows: the Organization's, and those of the Projects the caller may read,
 * narrowed to one Project and the Organization's when the list names a Project.
 */
export const orgOrProject = (projectId: string | null | undefined, ctx: Readable) =>
  sql`(${projectId ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${projectId ?? null}::uuid)
      AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})`;
type Readable = { permissions: { projectFilter(permission: PermissionName): SQL } };

/**
 * Holds a lock on `kind:id` until the transaction ends, keyed by its 64-bit hash: with a 32-bit one,
 * 77,000 keys held at once give even odds that two unrelated ones share a lock (static review N-lock).
 */
export const lockTx = (tx: Tx, kind: string, id: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${id}`}, 0))`);

/** Holds `kind:id` shared until the transaction ends: any number share it; `lockTx` waits for them all. */
export const lockTxShared = (tx: Tx, kind: string, id: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`${kind}:${id}`}, 0))`);

/**
 * Removes a person's unsent words 30 days after they last changed (docs/security.md, Data handling),
 * by the database clock, as the policy that shows the worker such a row reads it. Each
 * Organization's in its own session as its System Actor: the hold check that passes a held row
 * over judges only in a session of the row's Organization, and an unbound purge removes nothing.
 */
export async function purgeUnsent(db: Db): Promise<number> {
  const due = await withSession(db, { worker: true }, (tx) =>
    rows<{ id: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.system_actor_id FROM organizations o
           WHERE o.id IN (SELECT organization_id FROM unsent_texts WHERE updated_at < now() - interval '30 days' AND place <> 'version')
           ORDER BY o.id`,
    ),
  );
  let removed = 0;
  for (const o of due) {
    const session = { worker: true, organizationId: o.id, actorId: o.system_actor_id };
    removed += await withSession(db, session, async (tx) => {
      const deleted = await tx.execute(
        // An editor's draft of a definition waits for its save or Discard, never a timer (AU-11).
        sql`DELETE FROM unsent_texts WHERE updated_at < now() - interval '30 days' AND place <> 'version'`,
      );
      return deleted.rowCount ?? 0;
    });
  }
  return removed;
}

/**
 * A webhook's delivery log is kept 30 days (owner 2026-10-14; docs/data-model.md, Retention): each
 * try made by then, then each settled delivery last tried by then, which row-level security shows
 * the worker alone. A delivery still being tried stays, with its tries.
 */
export async function purgeDeliveryLog(tx: Tx): Promise<number> {
  await tx.execute(
    sql`DELETE FROM webhook_delivery_attempts a USING webhook_deliveries d
         WHERE a.delivery_id = d.id AND a.created_at < now() - interval '30 days'`,
  );
  const deleted = await tx.execute(
    sql`DELETE FROM webhook_deliveries d WHERE d.updated_at < now() - interval '30 days' AND d.status <> 'pending'`,
  );
  return deleted.rowCount ?? 0;
}

export async function purgeExpired(
  tx: Tx,
  table: "magic_links" | "sessions" | "installation_tokens",
  days = 1,
): Promise<number> {
  const deleted = await tx.execute(
    sql`DELETE FROM ${sql.identifier(table)} WHERE expires_at < now() - make_interval(days => ${days})`,
  );
  return deleted.rowCount ?? 0;
}
