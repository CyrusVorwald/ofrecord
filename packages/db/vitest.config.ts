import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { defineConfig } from "vitest/config";

/**
 * Each test file runs on its own clone of the template global setup migrates on the test cluster
 * (`TEST_DATABASE_URL`, `setup.ts`), with clients of its own, three files at a time as in the
 * service suite, or fewer under OFRECORD_TEST_WORKERS. What the files share across clones is safe
 * at once: roles are made once in global setup under a lock taken on the maintenance database,
 * `postgres`, so setups in every worktree take turns, and LEAKPROOF marks, LISTEN, the files' own
 * advisory locks, and the cancel of a failed test's sessions are each scoped to the file's
 * database.
 */
export default defineConfig({
  test: {
    name: "db",
    globalSetup: ["./src/testing/setup.ts"],
    setupFiles: ["./src/testing/database.ts"],
    maxWorkers: Math.min(3, testWorkers() ?? 3),
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
