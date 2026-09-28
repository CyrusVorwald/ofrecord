import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Every test shares one throwaway database (packages/db global setup); the coverage check runs last. */
class CoverageLast extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const rank = (f: TestSpecification) =>
      f.moduleId.endsWith("registry-coverage.test.ts") ? 1 : 0;
    return [...files].sort((a, b) => rank(a) - rank(b) || a.moduleId.localeCompare(b.moduleId));
  }
}

export default defineConfig({
  test: {
    name: "service",
    environment: "node",
    globalSetup: ["../db/src/testing/setup.ts"],
    fileParallelism: false,
    sequence: { sequencer: CoverageLast },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
