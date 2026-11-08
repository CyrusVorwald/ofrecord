import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { configDefaults, defineConfig } from "vitest/config";

const coverage = "src/registry-coverage.test.ts";

/**
 * Each test file runs on its own clone of the template the db package's global setup migrates,
 * three files at a time, fewer when OFRECORD_TEST_WORKERS says so. The coverage check reads what
 * every file recorded, so it is its own project in a later group, which `sequence.groupOrder`
 * orders. A `--sequence` flag replaces each project's sequence, group order included, and may then
 * run coverage before the files it reads have finished: that fails the run, never passes it.
 * The longest scenarios, a case list paged thirty times or a submission held four ways, take eight
 * seconds on a ten-core laptop and forty on CI's runner, so CI gives each test and hook
 * ninety seconds. `untilWaiting` (src/testing/harness.ts) waits two thirds of this; change both.
 */
const timeout = process.env.CI ? 90_000 : 30_000;

export default defineConfig({
  test: {
    globalSetup: ["../db/src/testing/setup.ts", "src/testing/coverage-setup.ts"],
    projects: [
      {
        test: {
          name: "service",
          setupFiles: ["../db/src/testing/database.ts"],
          exclude: [...configDefaults.exclude, coverage],
          maxWorkers: Math.min(3, testWorkers() ?? 3),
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
