import { configDefaults, defineConfig } from "vitest/config";

const coverage = "src/registry-coverage.test.ts";

/**
 * Each test file runs on its own clone of the template the db package's global setup migrates,
 * three files at a time. The coverage check reads what every file recorded, so it is its own
 * project in a later group. A `--sequence` flag replaces each project's sequence, group order
 * included; the differing worker counts then make Vitest refuse the run rather than mix the groups.
 */
export default defineConfig({
  test: {
    globalSetup: ["../db/src/testing/setup.ts"],
    projects: [
      {
        test: {
          name: "service",
          setupFiles: ["../db/src/testing/database.ts"],
          exclude: [...configDefaults.exclude, coverage],
          maxWorkers: 3,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: { name: "coverage", include: [coverage], maxWorkers: 1, sequence: { groupOrder: 1 } },
      },
    ],
  },
});
