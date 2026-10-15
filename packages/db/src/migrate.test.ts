import { describe, expect, it } from "vitest";
import { createDb } from "./index.ts";
import { migrate, unknownApplied } from "./migrate.ts";
import { databaseUrl } from "./testing/connect.ts";

/**
 * Wave 5 quality (N11): main's 0056 was renumbered to 0069, and drizzle passes over an applied
 * migration this checkout no longer holds, so a database that applied the old one was left neither
 * branch's schema, silently.
 */
describe.skipIf(!databaseUrl())("migrate", () => {
  it("refuses a database that applied a migration this checkout does not hold", async () => {
    const { pool } = createDb(databaseUrl() as string);
    try {
      expect(await unknownApplied(pool)).toBe(0);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('renumbered-elsewhere', 1)",
        );
        await client.query("COMMIT");
        await expect(migrate(databaseUrl() as string)).rejects.toThrow(
          /applied 1 migration this checkout does not hold/,
        );
      } finally {
        await client.query(
          "DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'renumbered-elsewhere'",
        );
        client.release();
      }
    } finally {
      await pool.end();
    }
  });
});
