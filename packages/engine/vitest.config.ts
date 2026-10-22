import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { defineConfig } from "vitest/config";

const workers = testWorkers();
export default defineConfig({
  test: {
    name: "engine",
    // A property test's first samples and the longest scenario pass 5 s on a loaded machine.
    testTimeout: 30_000,
    ...(workers && { maxWorkers: workers }),
  },
});
