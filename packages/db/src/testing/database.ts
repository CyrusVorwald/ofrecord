import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, inject } from "vitest";
import { useDatabase } from "./connect.ts";

/**
 * Vitest setup file, run before each test file: clones the migrated template global setup made
 * into a database of the file's own, so no file reads another's rows. Its `afterAll`, registered
 * before the file's, runs after them, and drops the clone once every client has closed or been cut.
 */
const template = inject("templateUrl");
if (template) {
  const url = new URL(template);
  const name = `${url.pathname.slice(1)}_${randomBytes(4).toString("hex")}`;
  // The drop ends every session on the clone, which only the admin role may do for the others.
  const maintenance = new URL(inject("adminUrl"));
  maintenance.pathname = "/postgres";
  const run = async (statement: string) => {
    const client = new Client({ connectionString: maintenance.href });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await run(`CREATE DATABASE ${name} TEMPLATE ${url.pathname.slice(1)} OWNER ofrecord_owner`);
  url.pathname = `/${name}`;
  useDatabase(url.href);
  // Under load the drop can wait on a session still closing; a second try after a pause is enough,
  // and the global teardown sweeps whatever a file leaves.
  afterAll(async () => {
    const drop = `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`;
    await run(drop).catch(() => sleep(2000).then(() => run(drop)));
  }, 120_000);
}
