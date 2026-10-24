import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { describe, expect, it, vi } from "vitest";
import { hasDatabase, testApp } from "./app.ts";

vi.mock("../app.ts", () => ({
  createApp: () => {
    throw new Error("the app failed to start");
  },
}));

/**
 * A test app whose setup throws ends what it made before the throw, so the file's afterAll has
 * nothing to close and the setup's own error is the one reported.
 */
describe.skipIf(!hasDatabase())("a test app whose setup fails", () => {
  it("ends the harness's pool when a later step of its setup throws", async () => {
    await expect(testApp()).rejects.toThrow("the app failed to start");
    const { pool: probe } = createDb(databaseUrl() as string, { ...testPoolLimits, max: 1 });
    try {
      // A backend takes a moment to leave pg_stat_activity once its client ends; an idle pooled
      // client left open would stay ten seconds, pg's idle timeout.
      await vi.waitFor(
        async () => {
          const { rows } = await probe.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND pid <> pg_backend_pid()`,
          );
          expect(rows[0]?.n).toBe(0);
        },
        { timeout: 2000, interval: 50 },
      );
    } finally {
      await probe.end();
    }
  });
});
