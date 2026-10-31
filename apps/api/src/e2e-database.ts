import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { createDb } from "@ofrecord/db";
import { e2eSettings } from "./env.ts";

/**
 * The browser tests' database made again before each run (final review §5), so a run starts from
 * a known state, migrated and seeded, never another run's cases: Playwright's web server runs this
 * before the production process. Only a database whose name ends in `_e2e`, a slot's own
 * `<db>_e2e`, is made again; any other (CI's `ofrecord`, a worktree's dev database) is left alone,
 * as is any with `OFRECORD_E2E_RESET=0`. It drops the database without force, so one another
 * process holds open is refused and said, never cut off. ci:local makes the same database again
 * before its browser job, which this then repeats.
 */

/** The database to make again and the server's own to do it from; none when it is not an e2e one. */
export function e2eDatabase(
  url: string | undefined,
  reset: string | undefined = undefined,
): { name: string; server: string } | undefined {
  if (!url || reset === "0") return undefined;
  const parsed = new URL(url);
  const name = decodeURIComponent(parsed.pathname.slice(1));
  if (!/^[a-z0-9_]+_e2e$/.test(name)) return undefined;
  parsed.pathname = "/postgres";
  return { name, server: parsed.toString() };
}

/** Drops and creates `name`, then migrates and seeds it as CI's browser job does. */
async function makeAgain(name: string, server: string) {
  const { pool } = createDb(server, { max: 1 });
  try {
    await pool.query(`DROP DATABASE IF EXISTS "${name}"`);
    await pool.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    throw new Error(
      `The browser tests' database ${name} could not be made again: ${(error as Error).message}. Close what holds it open, or set OFRECORD_E2E_RESET=0 to run against it as it is.`,
    );
  } finally {
    await pool.end();
  }
  const step = (script: string, cwd: string) => {
    const run = spawnSync(process.execPath, [script], {
      cwd,
      stdio: "inherit",
      env: e2eSettings().env,
    });
    if (run.status !== 0) throw new Error(`${script} failed while making ${name} again.`);
  };
  step("src/migrate.ts", resolve(import.meta.dirname, "../../../packages/db"));
  step("src/seed.ts", resolve(import.meta.dirname, ".."));
}

if (import.meta.main) {
  const { databaseUrl, reset } = e2eSettings();
  const found = e2eDatabase(databaseUrl, reset);
  if (found) {
    await makeAgain(found.name, found.server);
    console.log(`Made ${found.name} again, migrated and seeded.`);
  }
}
