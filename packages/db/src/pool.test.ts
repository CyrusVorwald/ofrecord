import { describe, expect, it } from "vitest";
import { createDb, serverPoolLimits } from "./index.ts";
import { databaseUrl } from "./testing/connect.ts";

/**
 * Wave 5 quality (X-S3): one case row held FOR UPDATE for 40 s and 12 dry runs on it made an
 * unrelated request wait 36 s, since the pool was pg's default (no lock or statement limit, and no
 * wait limit for a client), so requests queued behind one lock held every client.
 */
describe.skipIf(!databaseUrl())("the server's database pool", () => {
  it("bounds how long a statement waits for a lock, runs, and idles, and how long a request waits for a client", async () => {
    const { pool } = createDb(databaseUrl() as string);
    try {
      const client = await pool.connect();
      try {
        const show = async (name: string) =>
          (await client.query(`SHOW ${name}`)).rows[0][name] as string;
        expect(await show("lock_timeout")).toBe("5s");
        expect(await show("statement_timeout")).toBe("30s");
        expect(await show("idle_in_transaction_session_timeout")).toBe("5min");
      } finally {
        client.release();
      }
      expect(pool.options.connectionTimeoutMillis).toBe(serverPoolLimits.connectionTimeoutMs);
    } finally {
      await pool.end();
    }
  });

  it("refuses a statement that waits past the lock limit, with lock_not_available", async () => {
    const { pool } = createDb(databaseUrl() as string, { lockTimeoutMs: 200 });
    const holder = await pool.connect();
    try {
      // Any lock wait counts, a row's or an advisory one's.
      await holder.query("SELECT pg_advisory_lock(5003)");
      await expect(pool.query("SELECT pg_advisory_lock(5003)")).rejects.toMatchObject({
        code: "55P03",
      });
    } finally {
      await holder.query("SELECT pg_advisory_unlock(5003)");
      holder.release();
      await pool.end();
    }
  });

  it("gives up waiting for a client when every one is busy", async () => {
    const { pool } = createDb(databaseUrl() as string, { max: 1, connectionTimeoutMs: 200 });
    const busy = await pool.connect();
    try {
      await expect(pool.connect()).rejects.toThrow(/timeout/i);
    } finally {
      busy.release();
      await pool.end();
    }
  });
});
