import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { migrate } from "../migrate.ts";

/**
 * Vitest global setup. `DATABASE_URL` must point at a disposable cluster: the owner role persists
 * with a fixed password. Creates a non-superuser owner role and the database it owns that the
 * migrator brings up to date, named by a hash of the migrations and the migrator, so a run reuses
 * the template any earlier run made from the same ones and migrates only when they change, as
 * pgtestdb does (service T3-9). It hands the tests that template's URL, which each test file clones
 * (`database.ts`), the run's own id, which names this run's clones, and the database's clock to
 * start the tests' clock at. A superuser owner would hide the two ways this design fails closed in
 * production: FORCE ROW LEVEL SECURITY binds the owner, and a definer-rights function owned by a
 * plain role sees nothing. Roles are cluster-wide
 * and are never dropped. A reaper drops the clones finished files closed to connections
 * (`database.ts`) as the run goes, any run's, together, since each drop waits on a checkpoint of the
 * whole cluster; teardown stops it and drops every clone of this run left, a cut-off file's too,
 * and keeps the template for the next run.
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
  return `ofrecord_test_${hash.digest("hex").slice(0, 8)}`;
}

/** What a template's comment says once its migrations ran to the end. */
const MIGRATED = "migrated";

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl) {
    if (process.env.CI) throw new Error("DATABASE_URL is required in CI");
    return async () => {};
  }
  const databaseName = templateName();
  /** This run's id, the first half of each of its clones' suffix (`database.ts`). */
  const run = randomBytes(4).toString("hex");
  let databaseNow = "";
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    // Created here, not by the migration, because a role is created once per cluster. Setups run
    // in parallel, and concurrent GRANTs of one role collide, so each takes the lock in turn; it is
    // released when the client ends. The superuser grants the owner the two roles, which the
    // migration cannot without the admin option, and tests need SET ROLE.
    await admin.query("SELECT pg_advisory_lock(hashtext('ofrecord_test_roles'))");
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
    // holds its policies itself (migration 0114).
    await admin.query(`GRANT ofrecord_records TO ${OWNER_ROLE} WITH INHERIT FALSE, SET TRUE`);
    const { rows } = await admin.query<{ now: Date }>("SELECT now()");
    databaseNow = (rows[0] as { now: Date }).now.toISOString();
    // Runs that share the template take turns making it; one that finds it migrated uses it.
    await admin.query("SELECT pg_advisory_lock(hashtext($1))", [databaseName]);
    const found = await admin.query<{ note: string | null }>(
      "SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = $1",
      [databaseName],
    );
    if (found.rows[0]?.note !== MIGRATED) {
      // A template a run left half made is made again.
      await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${databaseName} OWNER ${OWNER_ROLE}`);
      await migrate(ownerUrlOf(adminUrl, databaseName).href);
      await admin.query(`COMMENT ON DATABASE ${databaseName} IS '${MIGRATED}'`);
    }
  } finally {
    await admin.end();
  }
  const ownerUrl = ownerUrlOf(adminUrl, databaseName);
  /**
   * This run's clones: the template's name, an underscore, the run's 8 hex characters, then 8 of
   * its file's own, so two runs on one template, or two files of one run, do not share a name.
   */
  const clones = () =>
    asAdmin(adminUrl, (client) =>
      client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE starts_with(datname, $1 || '_' || $2)",
        [databaseName, run],
      ),
    ).then((r) => r.rows.map((row) => row.datname));
  /**
   * Every closed clone, this run's or any other's: a file closes its clone only once done with it,
   * and nothing opens a closed one again, so a run killed before its teardown leaves nothing it
   * closed behind. Only a test clone's name, `ofrecord_test_<8 hex>_<16 hex>`, matches; a template,
   * an open clone, and every other database stay.
   */
  const closedClones = () =>
    asAdmin(adminUrl, (client) =>
      client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE datname ~ '^ofrecord_test_[0-9a-f]{8}_[0-9a-f]{16}$' AND NOT datallowconn",
      ),
    ).then((r) => r.rows.map((row) => row.datname));
  const reaper = reap(adminUrl, closedClones);
  const teardown = async () => {
    await reaper.stop();
    await dropAll(adminUrl, await clones());
  };
  project.provide("templateUrl", ownerUrl.href);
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

/** Runs `fn` on a connection of its own as the cluster's administrator. */
async function asAdmin<T>(adminUrl: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Drops `names` at once, each on its own connection. Each drop waits on a checkpoint of the whole
 * cluster, eight seconds and more under load, and drops that wait together share one: four took
 * 16 s at once and 42 s one after another.
 */
const dropAll = (adminUrl: string, names: string[]) =>
  Promise.allSettled(
    names.map((name) =>
      asAdmin(adminUrl, (client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)),
    ),
  ).then((results) => {
    for (const r of results) if (r.status === "rejected") console.warn("could not drop", r.reason);
  });

/** Drops every database `closed` lists, polling each second until stopped. */
function reap(adminUrl: string, closed: () => Promise<string[]>): { stop(): Promise<void> } {
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      await dropAll(adminUrl, await closed());
      await sleep(1000);
    }
  })().catch((error: unknown) => console.warn("the test database reaper stopped", error));
  return {
    async stop() {
      stopped = true;
      await done;
    },
  };
}
