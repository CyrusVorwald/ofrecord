import { escapeIdentifier, type Pool } from "pg";
import { describe, expect, it } from "vitest";
import { createDb } from "./index.ts";
import { journalMismatch, MIGRATE_LOCK, migrate, migratorPool } from "./migrate.ts";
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

  /**
   * Runtime R3-4: the server's pool sets its limits per transaction, so the migrator, which runs
   * outside one, sends its own at connect: a limit an agency set on the database or the login role
   * must not cut a migration short.
   */
  it("runs a migration with no time limit though the database sets one", () =>
    withPool(async (pool) => {
      const { rows } = await pool.query<{ name: string }>("SELECT current_database() AS name");
      const name = escapeIdentifier(rows[0]?.name as string);
      await pool.query(`ALTER DATABASE ${name} SET statement_timeout = '1s'`);
      const migrator = migratorPool(url());
      try {
        const shown = await migrator.query<{ statement_timeout: string }>("SHOW statement_timeout");
        expect(shown.rows[0]?.statement_timeout).toBe("0");
        const lock = await migrator.query<{ lock_timeout: string }>("SHOW lock_timeout");
        expect(lock.rows[0]?.lock_timeout).toBe("0");
      } finally {
        await migrator.end();
        await pool.query(`ALTER DATABASE ${name} RESET statement_timeout`);
      }
    }));

  it("keeps its limits off when the URL carries options of its own", async () => {
    const url = new URL(databaseUrl() as string);
    url.searchParams.set("options", "-c statement_timeout=1234 -c application_name=own-options");
    const migrator = migratorPool(url.toString());
    try {
      const { rows } = await migrator.query<{ timeout: string; name: string }>(
        "SELECT current_setting('statement_timeout') AS timeout, current_setting('application_name') AS name",
      );
      // Ours win, and the URL's own options still apply.
      expect(rows[0]).toEqual({ timeout: "0", name: "own-options" });
    } finally {
      await migrator.end();
    }
  });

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
        await other.query(`SELECT pg_advisory_lock(${MIGRATE_LOCK})`);
        await expect(migrate(url(), { lockWaitMs: 200 })).rejects.toThrow(
          /This run waited 0.2 s for another migration run/,
        );
        const waiting = migrate(url());
        await other.query(`SELECT pg_advisory_unlock(${MIGRATE_LOCK})`);
        await expect(waiting).resolves.toBeUndefined();
      } finally {
        other.release();
      }
    }));
});
