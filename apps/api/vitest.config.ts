import { defineConfig } from "vitest/config";

/** Each test file runs on its own clone of the template the db package's global setup migrates. */
export default defineConfig({
  test: {
    name: "api",
    environment: "node",
    globalSetup: ["../../packages/db/src/testing/setup.ts"],
    setupFiles: ["../../packages/db/src/testing/database.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    restoreMocks: true,
  },
});
