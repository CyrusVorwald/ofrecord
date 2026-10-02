import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** The immutability test runs first (docs/security.md). */
class ImmutabilityFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const rank = (f: TestSpecification) => (f.moduleId.endsWith("immutability.test.ts") ? 0 : 1);
    return [...files].sort((a, b) => rank(a) - rank(b) || a.moduleId.localeCompare(b.moduleId));
  }
}

export default defineConfig({
  test: {
    name: "db",
    environment: "node",
    globalSetup: ["./src/testing/setup.ts"],
    fileParallelism: false,
    sequence: { sequencer: ImmutabilityFirst },
    // The suite shares one client; a test cut off mid-transaction leaves its role set for the next.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
