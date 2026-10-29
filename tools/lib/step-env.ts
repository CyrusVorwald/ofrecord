/**
 * The part of a ci:local step's environment that points turbo at its cache.
 * The gate's clean checkout reads and writes one folder outside every checkout; `--here` leaves
 * `TURBO_CACHE_DIR` unset, so a working copy, whose `node_modules` and ignored files turbo does
 * not hash, never writes into the cache the gate replays, and uses the worktree's own instead
 * (turbo.json's `cacheDir`).
 */
import { join, resolve } from "node:path";

/** `OFRECORD_TURBO_CACHE`, resolved against the directory ci:local was started in, or the default. */
export const turboCacheDir = (env: Record<string, string | undefined>, home: string): string =>
  env.OFRECORD_TURBO_CACHE
    ? resolve(env.OFRECORD_TURBO_CACHE)
    : join(home, ".cache", "ofrecord", "turbo");

/** Turbo's cache variables for this run: the shared folder unless `--here`, and `--force` for `--no-cache`. */
export function turboEnv(options: {
  cacheDir: string;
  here: boolean;
  noCache: boolean;
}): Record<string, string> {
  return {
    ...(options.here ? {} : { TURBO_CACHE_DIR: options.cacheDir }),
    ...(options.noCache ? { TURBO_FORCE: "true" } : {}),
  };
}
