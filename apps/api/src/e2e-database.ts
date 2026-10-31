import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { createDb } from "@ofrecord/db";
import { e2eSettings } from "./env.ts";

/**
 * The browser tests' database made again before each run (final review §5), so a run starts from
 * a known state, migrated and seeded, never another run's cases: Playwright's web server runs this
 * before the production process. Playwright names the slot's own database (`.env`'s
 * `DATABASE_URL`) in `OFRECORD_E2E_SLOT_DATABASE_URL` and runs against `<db>_e2e` beside it, as
 * ci:local does (`tools/ci-local.ts`); only that database, on this machine, is made again. A run
 * with no `.env` (CI, ci:local's clean checkout, whose steps made it already), a `DATABASE_URL`
 * of another slot, `ofrecord_try`'s, a shared `ofrecord_test_*`, another host, and
 * `OFRECORD_E2E_RESET=0` are left alone. It drops the database without force, so one another
 * process holds open is refused and said, never cut off.
 */

/** The browser tests' database beside a slot's own: `<db>_e2e` on the same server. */
export function e2eUrlOf(slotUrl: string): string {
  const parsed = new URL(slotUrl);
  parsed.pathname = `/${decodeURIComponent(parsed.pathname.slice(1))}_e2e`;
  return parsed.toString();
}

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * The database to make again and the server's own to do it from: `url` only where it is the
 * slot's `<db>_e2e` on this machine and nothing shared; none otherwise.
 */
export function e2eDatabase(
  url: string | undefined,
  { slotUrl, reset }: { slotUrl: string | undefined; reset?: string | undefined },
): { name: string; server: string } | undefined {
  if (!url || !slotUrl || reset === "0") return undefined;
  const parsed = new URL(url);
  const expected = new URL(e2eUrlOf(slotUrl));
  const name = decodeURIComponent(parsed.pathname.slice(1));
  const own =
    parsed.host === expected.host &&
    parsed.pathname === expected.pathname &&
    localHosts.has(parsed.hostname);
  if (!own || !/^[a-z0-9_]+_e2e$/.test(name)) return undefined;
  if (name.startsWith("ofrecord_try") || name.startsWith("ofrecord_test_")) return undefined;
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
  const { databaseUrl, slotUrl, reset } = e2eSettings();
  const found = e2eDatabase(databaseUrl, { slotUrl, reset });
  if (found) {
    await makeAgain(found.name, found.server);
    console.log(`Made ${found.name} again, migrated and seeded.`);
  }
}
