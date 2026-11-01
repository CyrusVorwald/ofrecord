import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestProject } from "vitest/node";
import { migrate } from "../migrate.ts";
import { createReaper, TEMPLATE_FORMAT, USED_AT } from "./reaper.ts";

/**
 * Vitest global setup, on the test cluster `TEST_DATABASE_URL` names as its administrator, by
 * default the compose `postgres-test` in RAM (`TEST_CLUSTER`), never the app's `DATABASE_URL`. It
 * must be a disposable cluster: the owner role persists with a fixed password. Creates a
 * non-superuser owner role and the database it owns that the migrator brings up to date, named by a
 * hash of the migrations and the migrator, so a run reuses the template any earlier run made from
 * the same ones and migrates only when they change, as pgtestdb does (service T3-9). It hands the
 * tests that template's URL, which each test file clones (`database.ts`), the run's own id, which
 * names this run's clones, and the database's clock to start the tests' clock at. A superuser owner
 * would hide the two ways this design fails closed in production: FORCE ROW LEVEL SECURITY binds
 * the owner, and a definer-rights function owned by a plain role sees nothing. Roles are
 * cluster-wide and are never dropped. Every statement as the administrator runs on the maintenance
 * database, `postgres`, on the first of the two connections the reaper (`reaper.ts`) holds for the
 * run, which holds the run's locks before the run uses the template. The reaper drops this run's
 * clones finished files closed as the run goes, sweeps once for what dead runs left, older
 * templates among it, and at teardown drops every clone of this run left, a cut-off file's too, and
 * keeps the template for the next run.
 */
const OWNER_ROLE = "ofrecord_owner";
const OWNER_PASSWORD = "ofrecord_owner";

/** The migrations and the migrator that made a template: a change to either makes a new one. */
function templateName(): string {
  const migrations = resolve(import.meta.dirname, "../../migrations");
  const hash = createHash("sha256");
  const files = readdirSync(migrations, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".sql") || f.endsWith(".json"))
    .sort();
  for (const file of files) hash.update(file).update(readFileSync(join(migrations, file)));
  hash.update(readFileSync(resolve(import.meta.dirname, "../migrate.ts")));
  // A template of another format, made by code that takes other locks, is never this one.
  hash.update(TEMPLATE_FORMAT);
  return `ofrecord_test_${hash.digest("hex").slice(0, 8)}`;
}

/** The compose test cluster (`postgres-test` in compose.yaml), when TEST_DATABASE_URL is unset. */
const TEST_CLUSTER = "postgres://ofrecord:ofrecord@127.0.0.1:5433/postgres";

/**
 * Why global setup cannot start: where it looked, and how to start the cluster there, so a run
 * never reads as green with every database test skipped. Exported for its test.
 */
export function unreachableCluster(url: string, cause: unknown): Error {
  const { hostname, port } = new URL(url);
  const where = `${hostname}:${port || "5432"}`;
  const fix =
    url === TEST_CLUSTER
      ? "Start it with `docker compose up -d --wait postgres-test`, or point TEST_DATABASE_URL at one."
      : "Start the cluster TEST_DATABASE_URL names, or unset it for the compose postgres-test.";
  return new Error(`No test Postgres at ${where}. ${fix}`, { cause });
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const databaseUrl = process.env.TEST_DATABASE_URL || TEST_CLUSTER;
  const maintenance = new URL(databaseUrl);
  maintenance.pathname = "/postgres";
  const adminUrl = maintenance.href;
  const databaseName = templateName();
  /** This run's id, the first half of each of its clones' suffix (`database.ts`). */
  const run = randomBytes(4).toString("hex");
  const reaper = createReaper(adminUrl, databaseName, run);
  let databaseNow = "";
  try {
    const admin = await reaper.client().catch((error: unknown) => {
      throw unreachableCluster(databaseUrl, error);
    });
    // Created here, not by the migration, because a role is created once per cluster. Setups run
    // in parallel, across worktrees too, and concurrent GRANTs of one role collide, so each takes
    // the lock in turn, on the maintenance database, since an advisory lock is one database's. The
    // superuser grants the owner the two roles, which the migration cannot without the admin
    // option, and tests need SET ROLE.
    await admin.query("SELECT pg_advisory_lock(hashtext('ofrecord_test_roles'))");
    try {
      for (const spec of [
        `${OWNER_ROLE} LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${OWNER_PASSWORD}'`,
        "ofrecord_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT",
        "ofrecord_sql NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT",
        "ofrecord_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT",
      ]) {
        await admin.query(
          `DO $do$ BEGIN CREATE ROLE ${spec}; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $do$`,
        );
      }
      await admin.query(`GRANT ofrecord_app, ofrecord_sql TO ${OWNER_ROLE}`);
      // The owner gives the records functions to the records role, so it may become it, but never
      // holds its policies itself (`sql/roles.sql`).
      await admin.query(`GRANT ofrecord_records TO ${OWNER_ROLE} WITH INHERIT FALSE, SET TRUE`);
    } finally {
      await admin.query("SELECT pg_advisory_unlock(hashtext('ofrecord_test_roles'))");
    }
    const { rows } = await admin.query<{ now: Date }>("SELECT now()");
    databaseNow = (rows[0] as { now: Date }).now.toISOString();
    // Runs that share the template take turns making it; one that finds it migrated uses it.
    await admin.query("SELECT pg_advisory_lock(hashtext($1))", [databaseName]);
    try {
      const found = await admin.query<{ note: string | null }>(
        "SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = $1",
        [databaseName],
      );
      if (found.rows[0]?.note !== TEMPLATE_FORMAT) {
        // A template a run left half made is made again.
        await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
        await admin.query(`CREATE DATABASE ${databaseName} OWNER ${OWNER_ROLE}`);
        await migrate(ownerUrlOf(databaseUrl, databaseName).href);
        await admin.query(`COMMENT ON DATABASE ${databaseName} IS '${TEMPLATE_FORMAT}'`);
      }
      await admin.query(`ALTER DATABASE ${databaseName} SET ${USED_AT} = '${databaseNow}'`);
    } finally {
      await admin.query("SELECT pg_advisory_unlock(hashtext($1))", [databaseName]);
    }
  } catch (error) {
    await reaper.end();
    throw error;
  }
  const reaping = reaper.start();
  const teardown = async () => {
    await reaping.stop();
    await reaper.dropRun();
    await reaper.end();
  };
  project.provide("templateUrl", ownerUrlOf(databaseUrl, databaseName).href);
  project.provide("testRun", run);
  project.provide("adminUrl", adminUrl);
  project.provide("databaseNow", databaseNow);
  return teardown;
}

/** The URL of `database` as its owner, who runs the migrator. */
function ownerUrlOf(adminUrl: string, database: string): URL {
  const url = new URL(adminUrl);
  url.username = OWNER_ROLE;
  url.password = OWNER_PASSWORD;
  url.pathname = `/${database}`;
  return url;
}
