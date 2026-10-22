import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { createDb } from "./index.ts";
import { journalMismatch, migrate } from "./migrate.ts";
import { databaseUrl } from "./testing/connect.ts";

/**
 * Wave 5 quality (N11): main's 0056 was renumbered to 0069, and drizzle passes over an applied
 * migration this checkout no longer holds, so a database that applied the old one was left neither
 * branch's schema, silently. Quality sweep (db B-3, B-4): drizzle passes over a held migration
 * dated before the newest applied one too, and two runs at once both applied the same migrations.
 */
describe.skipIf(!databaseUrl())("migrate", () => {
  const url = () => databaseUrl() as string;
  async function withPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
    const { pool } = createDb(url());
    try {
      return await fn(pool);
    } finally {
      await pool.end();
    }
  }

  it("refuses a database that applied a migration this checkout does not hold", () =>
    withPool(async (pool) => {
      const client = await pool.connect();
      try {
        expect(await journalMismatch(client)).toEqual({ unknown: 0, skipped: 0 });
      } finally {
        client.release();
      }
      await pool.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('renumbered-elsewhere', 1)",
      );
      try {
        await expect(migrate(url())).rejects.toThrow(
          /applied 1 migration this checkout does not hold/,
        );
      } finally {
        await pool.query(
          "DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'renumbered-elsewhere'",
        );
      }
    }));

  it("refuses a held migration dated before the newest applied one, which drizzle would pass over", () =>
    withPool(async (pool) => {
      // As if a merge had put the first migration mid-journal: held, dated early, not applied.
      const { rows } = await pool.query<{ hash: string; created_at: string }>(
        "DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT min(id) FROM drizzle.__drizzle_migrations) RETURNING hash, created_at",
      );
      try {
        await expect(migrate(url())).rejects.toThrow(
          /holds 1 migration dated before the newest this database applied/,
        );
      } finally {
        await pool.query(
          "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
          [rows[0]?.hash, rows[0]?.created_at],
        );
      }
    }));

  it("waits its turn while another run holds the database, and gives up after the wait", () =>
    withPool(async (pool) => {
      const other = await pool.connect();
      try {
        await other.query("SELECT pg_advisory_lock(hashtext('ofrecord_migrate'))");
        await expect(migrate(url(), { lockWaitMs: 200 })).rejects.toThrow(
          /Another migration run has held this database/,
        );
        const waiting = migrate(url());
        await other.query("SELECT pg_advisory_unlock(hashtext('ofrecord_migrate'))");
        await expect(waiting).resolves.toBeUndefined();
      } finally {
        other.release();
      }
    }));
});
