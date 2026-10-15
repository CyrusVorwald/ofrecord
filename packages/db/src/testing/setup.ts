import { randomBytes } from "node:crypto";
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
 * and are never dropped; teardown drops the template and any clone a cut-off file left behind.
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
    // migration cannot without the admin option, and tests need SET ROLE; and makes the counting
    // role a member of `ofrecord_app`, which the owner cannot either.
    await admin.query("SELECT pg_advisory_lock(hashtext('ofrecord_test_roles'))");
    for (const spec of [
      `${OWNER_ROLE} LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${OWNER_PASSWORD}'`,
      "ofrecord_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT",
      "ofrecord_sql NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT",
      // Owns draft_counts (migration 0095), reading Cases as `ofrecord_app` does.
      "ofrecord_counter NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT",
    ]) {
      await admin.query(
        `DO $do$ BEGIN CREATE ROLE ${spec}; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $do$`,
      );
    }
    await admin.query(`GRANT ofrecord_app, ofrecord_sql, ofrecord_counter TO ${OWNER_ROLE}`);
    await admin.query("GRANT ofrecord_app TO ofrecord_counter");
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
  const teardown = async () => {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      const { rows } = await client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE datname = $1 OR datname LIKE $1 || '\\_%'",
        [databaseName],
      );
      for (const { datname } of rows) await client.query(`DROP DATABASE ${datname} WITH (FORCE)`);
    } finally {
      await client.end();
    }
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
