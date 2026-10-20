import { Client } from "pg";
import { describe, expect, inject, it } from "vitest";
import { databaseUrl } from "./connect.ts";
import { cancelSessions } from "./database.ts";

/**
 * A test Vitest timed out keeps running: its statements still hold the rows it locked, and the next
 * tests of its file wait past the lock timeout (static review, the lock wait under load). After a
 * failed test, the file's sessions are cancelled, so the runaway's next statement fails and its
 * transaction rolls back.
 */
describe.skipIf(!databaseUrl())("cancelling a failed test's sessions", () => {
  it("cancels a statement still running on the file's database", async () => {
    const runaway = new Client({ connectionString: databaseUrl() });
    await runaway.connect();
    try {
      const sleeping = runaway.query("SELECT pg_sleep(30)").then(
        () => "finished",
        (error: Error) => error.message,
      );
      // Until the statement is seen running.
      for (
        let i = 0;
        i < 50 && !(await cancelSessions(inject("adminUrl"), databaseUrl() as string));
        i++
      )
        await new Promise((done) => setTimeout(done, 50));
      expect(await sleeping).toMatch(/canceling statement due to user request/);
    } finally {
      await runaway.end();
    }
  });
});
