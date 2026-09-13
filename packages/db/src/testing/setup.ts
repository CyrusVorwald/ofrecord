import { randomBytes } from "node:crypto";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { migrate } from "../migrate.ts";

/**
 * Vitest global setup. `DATABASE_URL` must point at a disposable cluster: the owner role persists
 * with a fixed password. Creates a non-superuser owner role and a throwaway database it owns, runs the
 * migrator as that owner, and hands the tests its URL. A superuser owner would hide the two ways
 * this design fails closed in production: FORCE ROW LEVEL SECURITY binds the owner, and a
 * definer-rights function owned by a plain role sees nothing. Roles are cluster-wide and are never
 * dropped; the database is dropped on teardown.
 */
export const OWNER_ROLE = "ofrecord_owner";
const OWNER_PASSWORD = "ofrecord_owner";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl) {
    if (process.env.CI) throw new Error("DATABASE_URL is required in CI");
    return async () => {};
  }
  const databaseName = `ofrecord_test_${randomBytes(4).toString("hex")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`
      DO $do$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${OWNER_ROLE}') THEN
          BEGIN
            CREATE ROLE ${OWNER_ROLE} LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${OWNER_PASSWORD}';
          EXCEPTION WHEN duplicate_object THEN
            NULL; -- another test process created it first
          END;
        END IF;
      END
      $do$`);
    await admin.query(`CREATE DATABASE ${databaseName} OWNER ${OWNER_ROLE}`);
  } finally {
    await admin.end();
  }
  const grantMembership = async () => {
    // On a cluster where the roles were created by someone else the migration cannot grant them
    // to the owner (no admin option); the superuser can, and tests need SET ROLE.
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await client.query(`GRANT ofrecord_app, ofrecord_sql TO ${OWNER_ROLE}`);
    } finally {
      await client.end();
    }
  };

  const ownerUrl = new URL(adminUrl);
  ownerUrl.username = OWNER_ROLE;
  ownerUrl.password = OWNER_PASSWORD;
  ownerUrl.pathname = `/${databaseName}`;
  const teardown = async () => {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    } finally {
      await client.end();
    }
  };
  try {
    await migrate(ownerUrl.href);
    await grantMembership();
  } catch (error) {
    await teardown();
    throw error;
  }
  project.provide("databaseUrl", ownerUrl.href);
  return teardown;
}
