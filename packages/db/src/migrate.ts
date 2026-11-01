import { resolve } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as applyMigrations } from "drizzle-orm/node-postgres/migrator";
import type { PoolClient } from "pg";
import { createDb } from "./index.ts";

const migrationsFolder = resolve(import.meta.dirname, "../migrations");

/**
 * How the database's applied migrations disagree with this checkout's journal, by content hash, as
 * drizzle records each. `unknown` counts applied migrations the checkout does not hold: one written
 * by a branch whose migrations were since renumbered (wave 5 moved main's 0056 to 0069). `skipped`
 * counts held migrations not applied that are dated at or before the newest applied one, which
 * drizzle passes over, since it applies only what is dated after that: one a merge inserted
 * mid-journal, or one whose date was edited. Either leaves the schema neither branch's.
 * Pre-production, the database is reset (wave 5 quality, N11).
 */
export async function journalMismatch(
  client: Queryable,
): Promise<{ unknown: number; skipped: number }> {
  const held = readMigrationFiles({ migrationsFolder });
  const table = await client.query<{ found: boolean }>(
    "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS found",
  );
  if (!table.rows[0]?.found) return { unknown: 0, skipped: 0 };
  const applied = await client.query<{ hash: string; created_at: string | null }>(
    "SELECT hash, created_at FROM drizzle.__drizzle_migrations",
  );
  const known = new Set(held.map((m) => m.hash));
  const done = new Set(applied.rows.map((r) => r.hash));
  const newest = Math.max(0, ...applied.rows.map((r) => Number(r.created_at ?? 0)));
  return {
    unknown: applied.rows.filter((r) => !known.has(r.hash)).length,
    skipped: held.filter((m) => !done.has(m.hash) && m.folderMillis <= newest).length,
  };
}

type Queryable = Pick<PoolClient, "query">;

/**
 * The oldest PostgreSQL the schema runs on and CI proves: the records role is granted `WITH INHERIT
 * FALSE, SET TRUE` (`sql/roles.sql`), which is PostgreSQL 16's syntax.
 */
const MIN_SERVER_VERSION = 160000;
/**
 * One key for every run against a database, so two runs at once take turns: the two-key form, in a
 * class of its own, so no single-key advisory lock can collide with it.
 */
export const MIGRATE_LOCK = "20306, 1";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Applies every pending migration in journal order, in one transaction. Run as the owner role. Two
 * runs at once, two replicas or a retried deploy, take turns on an advisory lock: drizzle reads the
 * newest applied row before its transaction, so both would apply the same migrations. A run waits
 * at most `lockWaitMs` for another, so a stuck one fails the deploy instead of hanging it.
 */
export async function migrate(
  connectionString: string,
  { lockWaitMs = 10_000 }: { lockWaitMs?: number } = {},
): Promise<void> {
  const pool = migratorPool(connectionString);
  try {
    const client = await pool.connect();
    try {
      const version = Number(
        (await client.query("SHOW server_version_num")).rows[0]?.server_version_num,
      );
      if (version < MIN_SERVER_VERSION)
        throw new Error(
          `OfRecord needs PostgreSQL 16 or later; this server runs ${Math.floor(version / 10000)}.`,
        );
      await lock(client, lockWaitMs);
      try {
        const { unknown, skipped } = await journalMismatch(client);
        if (unknown > 0)
          throw new Error(
            `This database applied ${plural(unknown, "migration")} this checkout does not hold, such as one a renumbering or the 2026-10-31 baseline replaced. Reset it (drop and create the database, then migrate).`,
          );
        if (skipped > 0)
          throw new Error(
            `This checkout holds ${plural(skipped, "migration")} dated before the newest this database applied, which would be passed over, such as one a merge put mid-journal. Reset it (drop and create the database, then migrate).`,
          );
        await applyMigrations(drizzle(client), { migrationsFolder });
      } finally {
        // A session that is gone has let go of the lock already, and its error is the one to keep.
        await client.query(`SELECT pg_advisory_unlock(${MIGRATE_LOCK})`).catch(() => {});
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

/**
 * The migrator's one connection. A migration may wait for locks and run long: no limit applies, sent
 * at connect so neither the server's nor the login role's own can cut it short (runtime R3-4).
 */
export const migratorPool = (connectionString: string) =>
  createDb(
    connectionString,
    { max: 1, lockTimeoutMs: 0, statementTimeoutMs: 0, idleInTransactionMs: 0 },
    { atConnect: true },
  ).pool;

/** Takes the migration lock on `client` for its session, waiting at most `waitMs`. */
async function lock(client: PoolClient, waitMs: number): Promise<void> {
  await client.query(`SET lock_timeout = ${Math.max(1, Math.round(waitMs))}`);
  try {
    await client.query(`SELECT pg_advisory_lock(${MIGRATE_LOCK})`);
  } catch (error) {
    if ((error as { code?: string }).code !== "55P03") throw error;
    throw new Error(
      `This run waited ${waitMs / 1000} s for another migration run on this database. Let it finish, or end it, then migrate again.`,
    );
  } finally {
    await client.query("SET lock_timeout = 0");
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await migrate(url);
  console.log("migrations applied");
}
