import type { PermissionName } from "@ofrecord/schemas/lists";
import { type SQL, sql } from "drizzle-orm";
import { rows, type Tx } from "./session/index.ts";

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
 * One batch of a purge: a statement that deletes or clears at most `limit` rows, each in its own
 * worker-session transaction (runtime audit R2-12). No row lock is taken to choose them: the
 * append-only tables grant no UPDATE, and a row another pass deleted first is simply not deleted again.
 */
export type PurgeBatch = (limit: number) => SQL;

/** The ids of at most `limit` rows of `table` matching `where`, oldest by `age` first. */
export const idsOf = (table: string, where: SQL, age: string, limit: number) =>
  sql`SELECT id FROM ${sql.identifier(table)} WHERE ${where} ORDER BY ${sql.identifier(age)} LIMIT ${limit}`;
