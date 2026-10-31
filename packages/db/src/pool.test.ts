import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { CommitOutcomeUnknown, createDb, serverPoolLimits, type Tx, withSession } from "./index.ts";
import { databaseUrl } from "./testing/connect.ts";

/**
 * Wave 5 quality (X-S3): one case row held FOR UPDATE for 40 s and 12 dry runs on it made an
 * unrelated request wait 36 s, since the pool was pg's default (no lock or statement limit, and no
 * wait limit for a client), so requests queued behind one lock held every client.
 */
describe.skipIf(!databaseUrl())("the server's database pool", () => {
  /** The SQLSTATE on an error or its cause, as drizzle wraps the driver's. */
  const codeOf = (error: unknown) =>
    (error as { code?: string }).code ?? (error as { cause?: { code?: string } }).cause?.code;

  /**
   * Runtime R3-4: the limits were sent when a client connected, which a transaction-mode pooler
   * refuses or drops, so they are set at the start of each transaction instead.
   */
  it("gives a pooled transaction a 5 s lock_timeout though its connection set none", async () => {
    const { db, pool } = createDb(databaseUrl() as string);
    const limits = ["lock_timeout", "statement_timeout", "idle_in_transaction_session_timeout"];
    const show = async (tx: Tx) => {
      const { rows } = await tx.execute<{ v: string }>(
        sql`SELECT current_setting(n) AS v FROM unnest(ARRAY[${sql.join(
          limits.map((n) => sql`${n}`),
          sql`, `,
        )}]::text[]) WITH ORDINALITY AS s(n, i) ORDER BY i`,
      );
      return rows.map((r) => r.v);
    };
    try {
      expect(await withSession(db, {}, show)).toEqual(["5s", "30s", "5min"]);
      // A snapshot transaction's BEGIN carries its isolation level; the bind still follows it.
      expect(await withSession(db, {}, show, { snapshot: true })).toEqual(["5s", "30s", "5min"]);
      // Outside a transaction a client has the server's own values, whatever they are.
      const client = await pool.connect();
      try {
        // pg_settings gives both in the setting's own unit, milliseconds here.
        const { rows } = await client.query<{ setting: string; reset: string }>(
          "SELECT setting, reset_val AS reset FROM pg_settings WHERE name = ANY($1) ORDER BY name",
          [limits],
        );
        expect(rows).toHaveLength(3);
        for (const row of rows) expect(row.setting).toBe(row.reset);
        expect(rows.map((r) => r.setting)).not.toEqual(["300000", "5000", "30000"]);
      } finally {
        client.release();
      }
      expect(pool.options.connectionTimeoutMillis).toBe(serverPoolLimits.connectionTimeoutMs);
    } finally {
      await pool.end();
    }
  });

  it("refuses a statement that waits past the lock limit, with lock_not_available", async () => {
    const { db, pool } = createDb(databaseUrl() as string, { lockTimeoutMs: 200 });
    const holder = await pool.connect();
    try {
      // Any lock wait counts, a row's or an advisory one's.
      await holder.query("SELECT pg_advisory_lock(5003)");
      const waited = withSession(db, {}, (tx) => tx.execute(sql`SELECT pg_advisory_lock(5003)`));
      await expect(waited.catch(codeOf)).resolves.toBe("55P03");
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

  /**
   * Quality sweep (db B-1, B-2): a client Postgres ends while a transaction holds it emitted
   * 'error' with no listener, which ends the process, and drizzle's failed rollback hid the
   * server's code, so a transaction idle past its limit answered 500, not 503.
   */
  it("survives a session Postgres ends while a transaction holds it, and hands the caller the server's error", async () => {
    const { db, pool } = createDb(databaseUrl() as string);
    try {
      const ended = withSession(db, {}, async (tx) => {
        const [row] = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows;
        // This file's own clone and the backend this transaction holds, nothing else.
        await pool.query("SELECT pg_terminate_backend($1)", [row?.pid]);
        for (let i = 0; i < 50; i++) {
          const { rows } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [
            row?.pid,
          ]);
          if (rows.length === 0) break;
          await sleep(100);
        }
        await sleep(200);
        await tx.execute(sql`SELECT 2`);
      });
      await expect(ended).rejects.toMatchObject({ code: "57P01" });
      expect((await pool.query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
    } finally {
      await pool.end();
    }
  });

  it("answers a transaction idle past the limit with idle_in_transaction_session_timeout, and the pool goes on", async () => {
    const { db, pool } = createDb(databaseUrl() as string, { idleInTransactionMs: 500 });
    try {
      const idle = withSession(db, {}, async (tx) => {
        await tx.execute(sql`SELECT 1`);
        await sleep(2000);
        await tx.execute(sql`SELECT 2`);
      });
      await expect(idle).rejects.toMatchObject({ code: "25P03" });
      const after = await withSession(db, {}, (tx) =>
        tx.execute<{ one: number }>(sql`SELECT 1 AS one`),
      );
      expect(after.rows).toEqual([{ one: 1 }]);
    } finally {
      await pool.end();
    }
  });

  /** Ends the session `pid` from another of the pool's clients, after `ms`. This file's clone only. */
  const terminateAfter = (pool: Pool, pid: number | undefined, ms: number) =>
    sleep(ms).then(() => pool.query("SELECT pg_terminate_backend($1)", [pid]));

  it("hands the caller the server's error when Postgres ends the session during a statement", async () => {
    const { db, pool } = createDb(databaseUrl() as string);
    try {
      let ended: Promise<unknown> = Promise.resolve();
      const running = withSession(db, {}, async (tx) => {
        const [row] = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows;
        ended = terminateAfter(pool, row?.pid, 300);
        await tx.execute(sql`SELECT pg_sleep(5)`);
      });
      const error = await running.then(
        () => undefined,
        (e: unknown) => e,
      );
      await ended;
      expect(codeOf(error)).toBe("57P01");
    } finally {
      await pool.end();
    }
  });

  it("hands the caller the server's error when Postgres ends the session inside a savepoint", async () => {
    const { db, pool } = createDb(databaseUrl() as string);
    try {
      let ended: Promise<unknown> = Promise.resolve();
      const running = withSession(db, {}, async (tx) => {
        const [row] = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows;
        // As asActor and asSystem run their work: drizzle's failed `rollback to savepoint` hid it.
        await tx.transaction(async (sp) => {
          ended = terminateAfter(pool, row?.pid, 300);
          await sp.execute(sql`SELECT pg_sleep(5)`);
        });
      });
      const error = await running.then(
        () => undefined,
        (e: unknown) => e,
      );
      await ended;
      expect(codeOf(error)).toBe("57P01");
    } finally {
      await pool.end();
    }
  });

  it("answers a session ended during COMMIT as an unknown outcome, with no code to try again on", async () => {
    const { db, pool } = createDb(databaseUrl() as string);
    try {
      let ended: Promise<unknown> = Promise.resolve();
      const committing = withSession(db, {}, async (tx) => {
        const [row] = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows;
        // As the owner, a deferred trigger that makes COMMIT itself take two seconds.
        await tx.execute(sql`RESET ROLE`);
        await tx.execute(sql`CREATE TEMP TABLE slow_commit (n int) ON COMMIT DROP`);
        await tx.execute(
          sql.raw(
            "CREATE FUNCTION pg_temp.slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(2); RETURN NULL; END $$",
          ),
        );
        await tx.execute(
          sql.raw(
            "CREATE CONSTRAINT TRIGGER slow AFTER INSERT ON slow_commit DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.slow()",
          ),
        );
        await tx.execute(sql`INSERT INTO slow_commit VALUES (1)`);
        ended = terminateAfter(pool, row?.pid, 500);
      });
      const error = await committing.then(
        () => undefined,
        (e: unknown) => e,
      );
      await ended;
      expect(error).toBeInstanceOf(CommitOutcomeUnknown);
      expect(codeOf(error)).toBeUndefined();
      expect(codeOf((error as CommitOutcomeUnknown).serverError)).toBe("57P01");
    } finally {
      await pool.end();
    }
  });
  const LATE = "A query was sent after its transaction ended.";

  /**
   * Runtime audit R3-7: a promise a handler did not await kept its transaction's client after
   * release, so its query ran in the next checkout's transaction under that checkout's binding.
   */
  it("refuses a query sent on a transaction after it returned, so it never reaches the next checkout", async () => {
    const { db, pool } = createDb(databaseUrl() as string, { max: 1 });
    try {
      let late: Promise<unknown> = Promise.resolve();
      await withSession(db, { organizationId: "org-a" }, async (tx) => {
        late = sleep(50)
          .then(() => tx.execute(sql`SELECT current_setting('app.organization_id', true) AS org`))
          .catch((error: unknown) => error);
      });
      const next = withSession(db, { organizationId: "org-b" }, async (tx) => {
        await tx.execute(sql`SELECT pg_sleep(0.2)`);
        return (
          await tx.execute<{ org: string }>(
            sql`SELECT current_setting('app.organization_id', true) AS org`,
          )
        ).rows[0];
      });
      expect(await late).toMatchObject({ cause: { message: LATE } });
      expect(await next).toEqual({ org: "org-b" });
    } finally {
      await pool.end();
    }
  });

  it("refuses a query sent while the transaction commits, which would run without the session's role", async () => {
    const { db, pool } = createDb(databaseUrl() as string, { max: 1 });
    try {
      let late: Promise<unknown> = Promise.resolve();
      await withSession(db, { organizationId: "org-a" }, async (tx) => {
        late = new Promise((resolve) => setImmediate(resolve))
          .then(() => tx.execute(sql`SELECT current_user AS who`))
          .catch((error: unknown) => error);
      });
      expect(await late).toMatchObject({ cause: { message: LATE } });
    } finally {
      await pool.end();
    }
  });

  it("destroys a client that comes back still inside a transaction, never pooling it", async () => {
    const { db, pool } = createDb(databaseUrl() as string, { max: 1 });
    try {
      pool.once("acquire", (client) => {
        vi.spyOn(client, "getTransactionStatus").mockReturnValue("T");
      });
      await withSession(db, {}, (tx) => tx.execute(sql`SELECT 1`));
      expect(pool.totalCount).toBe(0);
    } finally {
      await pool.end();
    }
  });
});
