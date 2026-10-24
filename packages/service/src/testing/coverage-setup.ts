import { rmSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { coverageFileFor } from "./coverage.ts";

/** Removes the run's coverage file once the run ends, a whole run or one file (coverage.ts). */
export function setup(project: TestProject): () => void {
  return () => {
    const { templateUrl, testRun } = project.getProvidedContext();
    rmSync(coverageFileFor(templateUrl, testRun), { force: true });
  };
}
