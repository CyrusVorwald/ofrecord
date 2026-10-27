import type { Db } from "@ofrecord/db";
import type { PermissionName } from "@ofrecord/schemas/lists";
import { type SQL, sql } from "drizzle-orm";
import { rows, type Tx, withSession } from "./session/index.ts";

/**
 * An array as one parameter; node-postgres sends a JS array as a Postgres array literal, so no
 * caller builds one by hand (quality B-10).
 */
const array =
  <T extends string | number>(type: "text" | "uuid" | "integer" | "smallint" | "date") =>
  (values: readonly T[]) =>
    sql`${sql.param(values)}::${sql.raw(type)}[]`;
export const textArray = array<string>("text");
export const uuidArray = array<string>("uuid");
export const integerArray = array<number>("integer");
export const smallintArray = array<number>("smallint");
/** ISO calendar days, `2026-11-26`. */
export const dateArray = array<string>("date");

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

/** As `lockTx`, without waiting: whether the lock was taken, false when another transaction holds it. */
export const tryLockTx = async (tx: Tx, kind: string, id: string): Promise<boolean> =>
  (
    await rows<{ ok: boolean }>(
      tx,
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`${kind}:${id}`}, 0)) AS ok`,
    )
  )[0]?.ok === true;

/** Holds `kind:id` shared until the transaction ends: any number share it; `lockTx` waits for them all. */
export const lockTxShared = (tx: Tx, kind: string, id: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`${kind}:${id}`}, 0))`);

/**
 * Removes a person's unsent words 30 days after they last changed (docs/security.md, Data handling),
 * by the database clock, as the policy that shows the worker such a row reads it. Each
 * Organization's in its own session as its System Actor: the hold check that passes a held row
 * over judges only in a session of the row's Organization, and an unbound purge removes nothing.
 */
export async function purgeUnsent(
  db: Db,
  /** Ends the loop between Organizations once the worker stops (runtime audit R1-15). */
  signal?: AbortSignal,
): Promise<number> {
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
    if (signal?.aborted) break;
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
 * One batch of a purge: a statement that deletes or clears at most `limit` rows, each in its own
 * worker-session transaction (runtime audit R2-12). No row lock is taken to choose them: the
 * append-only tables grant no UPDATE, and a row another pass deleted first is simply not deleted again.
 */
export type PurgeBatch = (limit: number) => SQL;

/** The ids of at most `limit` rows of `table` matching `where`, oldest by `age` first. */
export const idsOf = (table: string, where: SQL, age: string, limit: number) =>
  sql`SELECT id FROM ${sql.identifier(table)} WHERE ${where} ORDER BY ${sql.identifier(age)} LIMIT ${limit}`;

/**
 * A webhook's delivery log is kept 30 days (owner 2026-10-14; docs/data-model.md, Retention): each
 * try made by then of a settled delivery, then each settled delivery last tried by then with no try left, which row-level
 * security shows the worker alone. A delivery still being tried stays, with its tries.
 */
export const purgeDeliveryLog: PurgeBatch[] = [
  (limit) =>
    sql`DELETE FROM webhook_delivery_attempts WHERE id IN (${idsOf(
      "webhook_delivery_attempts",
      sql`created_at < now() - interval '30 days'
          AND EXISTS (SELECT 1 FROM webhook_deliveries d
                       WHERE d.id = webhook_delivery_attempts.delivery_id AND d.status <> 'pending')`,
      "created_at",
      limit,
    )})`,
  (limit) =>
    sql`DELETE FROM webhook_deliveries WHERE id IN (${idsOf(
      "webhook_deliveries",
      sql`updated_at < now() - interval '30 days' AND status <> 'pending'
          AND NOT EXISTS (SELECT 1 FROM webhook_delivery_attempts a WHERE a.delivery_id = webhook_deliveries.id)`,
      "updated_at",
      limit,
    )})`,
];

/** Rows of `table` expired `days` ago by the database clock, as the worker's policies judge them. */
export const purgeExpired =
  (table: "magic_links" | "sessions" | "installation_tokens", days = 1): PurgeBatch =>
  (limit) =>
    sql`DELETE FROM ${sql.identifier(table)} WHERE id IN (${idsOf(
      table,
      sql`expires_at < now() - make_interval(days => ${days})`,
      "expires_at",
      limit,
    )})`;
