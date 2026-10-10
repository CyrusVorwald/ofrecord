import { defineConfig } from "vitest/config";

/**
 * Under Stryker every test counts the mutants it reaches, so the rule-table sweeps in
 * verify.test.ts, a fifth of a second in a plain run, took over thirty seconds on a four-core
 * runner. Stryker names each of its workers in STRYKER_MUTATOR_WORKER; a plain run keeps Vitest's
 * five seconds.
 */
export default defineConfig({
  test: {
    name: "engine",
    testTimeout: process.env.STRYKER_MUTATOR_WORKER === undefined ? undefined : 60_000,
  },
});
