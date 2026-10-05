import { defineConfig } from "vitest/config";

/** Each test file runs on its own clone of the template global setup migrates. */
export default defineConfig({
  test: {
    name: "db",
    environment: "node",
    globalSetup: ["./src/testing/setup.ts"],
    setupFiles: ["./src/testing/database.ts"],
    fileParallelism: false,
    // The suite shares one client; a test cut off mid-transaction leaves its role set for the next.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
