import { availableParallelism } from "node:os";

/**
 * The most workers a Vitest or Playwright run starts, from OFRECORD_TEST_WORKERS, so several
 * worktrees can test at once on one machine; unset (or empty) leaves each runner's own default.
 * A value above the machine's logical cores is lowered to them.
 */
export function testWorkers(): number | undefined {
  const value = process.env.OFRECORD_TEST_WORKERS;
  if (!value) return undefined;
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`OFRECORD_TEST_WORKERS must be a positive integer, not "${value}"`);
  }
  const cores = availableParallelism();
  if (Number(value) <= cores) return Number(value);
  // Playwright loads the config again in each worker, which TEST_WORKER_INDEX marks; say it once.
  if (process.env.TEST_WORKER_INDEX === undefined) {
    console.warn(
      `OFRECORD_TEST_WORKERS is ${value}, above this machine's ${cores} cores; using ${cores}`,
    );
  }
  return cores;
}
