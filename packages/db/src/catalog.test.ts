import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { renderPrelude, renderSecurity } from "./render.ts";
import * as schema from "./schema/index.ts";
import { catalogDiff, catalogOf } from "./testing/catalog.ts";
import { connectOwner, databaseUrl, templateUrl, testRun } from "./testing/connect.ts";

/**
 * The migrations make exactly what the declared sources say: the tables Drizzle renders from
 * `src/schema`, and the hand-written layer `render.ts` renders from `sql/`, grants.ts, policies.ts
 * and triggers.ts. A second database of this run is built from those sources alone and its catalog
 * compared, object by object, with the file's migrated clone, so a schema change fails here until
 * its migration matches, and a migration fails until its source does. Each table's policies, grants
 * and triggers, the functions, the view and the indexes are all held this way. Roles belong to the
 * cluster, so both databases see the same ones, and the suites' setup makes them before migrating;
 * the squash's proof compared the roles the prelude makes on fresh clusters. What the declarations
 * themselves ask, read without the renderer, policies.test.ts and grants.test.ts hold.
 *
 * Before narrowing a policy: an UPDATE policy's USING also filters `FOR UPDATE`, `FOR NO KEY
 * UPDATE`, `FOR SHARE` and `FOR KEY SHARE` locks, so on a table the service locks as the caller a
 * stricter USING hides the row from the lock's read with no error. There USING stays at row
 * visibility, and a rule on the caller's permission or on which column changes is a BEFORE UPDATE
 * trigger comparing OLD and NEW (ADR 0008, section 2).
 */
describe.skipIf(!databaseUrl())("the migrations, against their declared sources", () => {
  let migrated: Client;
  let rendered: Client;
  /** Named as a clone of this run, so the reaper drops it should the file be cut off. */
  const name = `${new URL(templateUrl() as string).pathname.slice(1)}_${testRun()}${randomBytes(4).toString("hex")}`;
  const admin = async (statement: string) => {
    const client = new Client({ connectionString: inject("adminUrl") });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    migrated = await connectOwner();
    await admin(`CREATE DATABASE ${name} OWNER ofrecord_owner`);
    const url = new URL(databaseUrl() as string);
    url.pathname = `/${name}`;
    rendered = new Client({ connectionString: url.href });
    await rendered.connect();
    const tables = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
    await rendered.query("BEGIN");
    await rendered.query(renderPrelude());
    await rendered.query(tables.join("\n"));
    await rendered.query(renderSecurity());
    await rendered.query("COMMIT");
  }, 120_000);

  afterAll(async () => {
    await migrated?.end();
    await rendered?.end();
    await admin(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
  });

  /**
   * A database's own grants and settings are not copied from its template, and the harness sets a
   * clone's, so a clone and a database built here cannot agree on them; the squash's proof across
   * two fresh clusters compares them.
   */
  const ofObjects = async (client: Client) =>
    (await catalogOf(client)).filter((l) => !l.startsWith("database "));

  it("make the catalog the sources render, object by object", async () => {
    expect(catalogDiff(await ofObjects(migrated), await ofObjects(rendered))).toEqual([]);
  });

  it("would notice a difference in any one object", async () => {
    await rendered.query("BEGIN");
    try {
      await rendered.query(
        'CREATE POLICY allow_all ON "cases" AS RESTRICTIVE TO ofrecord_app USING (true)',
      );
      await rendered.query("ALTER TABLE organizations ALTER COLUMN name SET STATISTICS 50");
      await rendered.query(
        "CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$",
      );
      const diff = catalogDiff(await ofObjects(migrated), await ofObjects(rendered));
      expect(
        diff.filter((l) => l.startsWith("+")).map((l) => l.split(" ").slice(1, 3).join(" ")),
      ).toEqual([
        "column public.organizations.name",
        expect.stringMatching(/^function set_updated_at\(\)/),
        "policy public.cases.allow_all",
      ]);
    } finally {
      await rendered.query("ROLLBACK");
    }
  });
});
