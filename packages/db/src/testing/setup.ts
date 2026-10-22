import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { migrate } from "../migrate.ts";

/**
 * Vitest global setup. `DATABASE_URL` must point at a disposable cluster: the owner role persists
 * with a fixed password. Creates a non-superuser owner role and a throwaway database it owns, runs the
 * migrator as that owner, and hands the tests its URL as the template each test file clones
 * (`database.ts`), with the database's clock to start the tests' clock at. A superuser owner would
 * hide the two ways this design fails closed in production: FORCE ROW LEVEL SECURITY binds the
 * owner, and a definer-rights function owned by a plain role sees nothing. Roles are cluster-wide
 * and are never dropped. A reaper drops the clones finished files closed to connections
 * (`database.ts`) as the run goes, any run's, together, since each drop waits on a checkpoint of the
 * whole cluster; teardown stops it and drops the template and every clone of this run left, a
 * cut-off file's too.
 */
const OWNER_ROLE = "ofrecord_owner";
const OWNER_PASSWORD = "ofrecord_owner";

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl) {
    if (process.env.CI) throw new Error("DATABASE_URL is required in CI");
    return async () => {};
  }
  const databaseName = `ofrecord_test_${randomBytes(4).toString("hex")}`;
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
    await admin.query(`CREATE DATABASE ${databaseName} OWNER ${OWNER_ROLE}`);
    const { rows } = await admin.query<{ now: Date }>("SELECT now()");
    databaseNow = (rows[0] as { now: Date }).now.toISOString();
  } finally {
    await admin.end();
  }
  const ownerUrl = new URL(adminUrl);
  ownerUrl.username = OWNER_ROLE;
  ownerUrl.password = OWNER_PASSWORD;
  ownerUrl.pathname = `/${databaseName}`;
  /** This run's clones, each its template's name and an underscore, then 8 hex characters. */
  const clones = () =>
    asAdmin(adminUrl, (client) =>
      client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE starts_with(datname, $1 || '_')",
        [databaseName],
      ),
    ).then((r) => r.rows.map((row) => row.datname));
  /**
   * Every closed clone, this run's or any other's: a file closes its clone only once done with it,
   * and nothing opens a closed one again, so a run killed before its teardown leaves nothing it
   * closed behind. Only a test clone's name, `ofrecord_test_<8 hex>_<8 hex>`, matches; a template,
   * an open clone, and every other database stay.
   */
  const closedClones = () =>
    asAdmin(adminUrl, (client) =>
      client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE datname ~ '^ofrecord_test_[0-9a-f]{8}_[0-9a-f]{8}$' AND NOT datallowconn",
      ),
    ).then((r) => r.rows.map((row) => row.datname));
  const reaper = reap(adminUrl, closedClones);
  const teardown = async () => {
    await reaper.stop();
    await dropAll(adminUrl, [databaseName, ...(await clones())]);
  };
  try {
    await migrate(ownerUrl.href);
  } catch (error) {
    await teardown();
    throw error;
  }
  project.provide("templateUrl", ownerUrl.href);
  project.provide("adminUrl", adminUrl);
  project.provide("databaseNow", databaseNow);
  return teardown;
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
