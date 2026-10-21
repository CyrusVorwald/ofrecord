import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { configDefaults, defineConfig } from "vitest/config";

const coverage = "src/registry-coverage.test.ts";

/**
 * Each test file runs on its own clone of the template the db package's global setup migrates,
 * three files at a time. The coverage check reads what every file recorded, so it is its own
 * project in a later group. Neither project is at group order 0, where Vitest moves a one-worker
 * project into a group of its own run after every numbered one. A `--sequence` flag replaces each
 * project's sequence, group order included: both are then at 0, and coverage, at one worker, runs
 * last in that group of its own while service, at two or more, runs before it. So
 * OFRECORD_TEST_WORKERS lowers the three to the cap but never below two: at 1 or 2 service runs
 * two files at a time, at 3 or more three, and coverage always one.
 * The longest scenarios, a case list paged thirty times or a submission held four ways, take eight
 * seconds on a ten-core laptop and forty on CI's runner, so CI gives each test and hook
 * ninety seconds.
 */
const timeout = process.env.CI ? 90_000 : 30_000;
const workers = Math.max(2, Math.min(3, testWorkers() ?? 3));

export default defineConfig({
  test: {
    globalSetup: ["../db/src/testing/setup.ts", "src/testing/coverage-setup.ts"],
    projects: [
      {
        test: {
          name: "service",
          setupFiles: ["../db/src/testing/database.ts"],
          exclude: [...configDefaults.exclude, coverage],
          maxWorkers: workers,
          sequence: { groupOrder: 1 },
          testTimeout: timeout,
          hookTimeout: timeout,
        },
      },
      {
        test: { name: "coverage", include: [coverage], maxWorkers: 1, sequence: { groupOrder: 2 } },
      },
    ],
  },
});
