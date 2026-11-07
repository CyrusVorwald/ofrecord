/**
 * The web package's tests, its `test` script (`pnpm --filter @ofrecord/web test`): the unit tests,
 * the stories in `SHARDS` shards, the stories at full motion, the PDF stories, the stories under a
 * coarse pointer (those tagged `touch`) in `SHARDS` shards, then those of them at full motion too,
 * each run a Vitest and a Chromium of its own, since one browser for every story file closed
 * partway under memory pressure and skipped over a hundred of them (end-of-wave fix list, 29
 * October). Every run
 * takes the arguments given, so a file or `--maxWorkers=2` reaches each, and a run a filter
 * leaves empty passes; with none, a project that finds no test fails, as `vitest run` does. Every run runs whatever an earlier one answered, and the script fails if
 * any did, naming each.
 *
 *   node ../../tools/web-test.ts [vitest arguments]   (from apps/web)
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** How many shards the story project runs in. */
export const SHARDS = 4;

/** Each run's Vitest arguments, `args` passed to every one. */
export function runs(args: readonly string[]): string[][] {
  const project = (name: string, ...more: string[]) => [
    "run",
    "--project",
    name,
    ...(args.length ? ["--passWithNoTests"] : []),
    ...more,
    ...args,
  ];
  return [
    project("web"),
    ...Array.from({ length: SHARDS }, (_, i) => project("stories", `--shard=${i + 1}/${SHARDS}`)),
    project("motion stories"),
    project("pdf stories"),
    // Sharded as the stories are: one Chromium under touch emulation loading every story file
    // closed partway in four of six runs (web-15); in four shards, none of eight did.
    ...Array.from({ length: SHARDS }, (_, i) =>
      project("stories touch", `--shard=${i + 1}/${SHARDS}`),
    ),
    // Five stories, in one run.
    project("motion stories touch"),
  ];
}

if (import.meta.main) {
  const failed: string[] = [];
  for (const run of runs(process.argv.slice(2))) {
    // The web package's own Vitest, run from apps/web as its script is.
    const done = spawnSync(join("node_modules", ".bin", "vitest"), run, { stdio: "inherit" });
    if (done.status !== 0) failed.push(run.slice(1).join(" "));
  }
  if (failed.length) {
    console.error(`These web test runs failed:\n  ${failed.join("\n  ")}`);
    process.exit(1);
  }
}
