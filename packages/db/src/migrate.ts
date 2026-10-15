import { resolve } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate as applyMigrations } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import { createDb } from "./index.ts";

const migrationsFolder = resolve(import.meta.dirname, "../migrations");

/**
 * Refuses a database that applied a migration this checkout does not hold, by content hash, as
 * drizzle records each: one written by a branch whose migrations were since renumbered (wave 5
 * moved main's 0056 to 0069), which drizzle would otherwise pass over, leaving the schema neither
 * branch's. Pre-production, the database is reset (wave 5 quality, N11).
 */
export async function unknownApplied(pool: Pool): Promise<number> {
  const known = new Set(readMigrationFiles({ migrationsFolder }).map((m) => m.hash));
  const table = await pool.query<{ found: boolean }>(
    "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS found",
  );
  if (!table.rows[0]?.found) return 0;
  const applied = await pool.query<{ hash: string }>(
    "SELECT hash FROM drizzle.__drizzle_migrations",
  );
  return applied.rows.filter((r) => !known.has(r.hash)).length;
}

/** Applies every pending migration in journal order, in one transaction. Run as the owner role. */
export async function migrate(connectionString: string): Promise<void> {
  // A migration may wait for locks and run long; the server's limits do not apply.
  const { db, pool } = createDb(connectionString, {
    lockTimeoutMs: 0,
    statementTimeoutMs: 0,
    idleInTransactionMs: 0,
  });
  try {
    const unknown = await unknownApplied(pool);
    if (unknown > 0)
      throw new Error(
        `This database applied ${unknown} migration${unknown === 1 ? "" : "s"} this checkout does not hold, such as one numbered again since. Reset it (drop and create the database, then migrate).`,
      );
    await applyMigrations(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await migrate(url);
  console.log("migrations applied");
}
