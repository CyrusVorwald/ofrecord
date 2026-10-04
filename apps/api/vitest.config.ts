import { defineConfig } from "vitest/config";

/** The API suite runs against the throwaway database the db package's global setup creates. */
export default defineConfig({
  test: {
    name: "api",
    environment: "node",
    globalSetup: ["../../packages/db/src/testing/setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
