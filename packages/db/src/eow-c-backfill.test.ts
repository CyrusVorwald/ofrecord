import { readdirSync, readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";

/**
 * The backfills of the final review's fixes (eow-c; review M1), run as the migration runs them: by
 * the owner, whom forced row security binds too, on data staged beforehand. Each block is run as
 * written, lifting row security itself; a block that lifted it on the table it writes alone read
 * nothing of the tables it joins and changed no row.
 */
describe.skipIf(!databaseUrl())("the eow-c backfills, on a database with data", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  /** The block of the migration that starts at `marker`, through its end marker. */
  const block = (marker: string) => {
    const dir = new URL("../migrations/", import.meta.url);
    const file = readdirSync(dir).find((f) =>
      readFileSync(new URL(f, dir), "utf8").includes(marker),
    );
    if (!file) throw new Error(`No migration holds "${marker}".`);
    const text = readFileSync(new URL(file, dir), "utf8");
    const start = text.indexOf(marker);
    return text
      .slice(start, text.indexOf("-- eow-c backfill end", start))
      .split("--> statement-breakpoint");
  };

  /** Runs `fn` as the owner past row security, then puts row security back on `tables`. */
  async function staged(tables: string[], fn: () => Promise<void>) {
    for (const t of tables) await client.query(`ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY`);
    await fn();
    for (const t of tables) await client.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY`);
  }

  it("names the import that made each record an applied import created", async () => {
    const project = fx.A.projects[0];
    const recordId = uuidv7();
    await client.query("BEGIN");
    try {
      await staged(["records", "import_jobs", "objects", "projects"], async () => {
        await client.query(
          `INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [recordId, fx.A.id, project.id, project.objectId, fx.A.adminActorId],
        );
        await client.query(
          `INSERT INTO import_jobs (id, organization_id, project_id, target, object_id, file_name, columns, rows,
                                    row_count, mapping, outcome, status, applied_by_actor_id, applied_at, undo_until,
                                    created_by_actor_id)
           VALUES ($1, $2, $3, 'records', $4, 'made.csv', '[]', '[]', 1, '[]', $5, 'applied', $6, now(),
                   now() + interval '1 day', $6)`,
          [
            uuidv7(),
            fx.A.id,
            project.id,
            project.objectId,
            JSON.stringify({
              rows: [{ row: 2, outcome: "create", record_id: recordId }],
              before: {},
            }),
            fx.A.adminActorId,
          ],
        );
      });
      for (const statement of block("-- eow-c backfill: records.import_id"))
        await client.query(statement);
      await staged(["records"], async () => {
        const read = await client.query<{ import_id: string | null }>(
          "SELECT import_id FROM records WHERE id = $1",
          [recordId],
        );
        expect(read.rows[0]?.import_id).not.toBeNull();
      });
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("gives a live App granted the package operations project.export in each of its Projects", async () => {
    await client.query("BEGIN");
    try {
      let app: { id: string; actor_id: string; project_ids: string[] } | undefined;
      await staged(["installations", "permission_rules"], async () => {
        app = (
          await client.query<{ id: string; actor_id: string; project_ids: string[] }>(
            "SELECT id, actor_id, project_ids FROM installations WHERE organization_id = $1 LIMIT 1",
            [fx.A.id],
          )
        ).rows[0];
        if (!app) throw new Error("The fixture has no Installation.");
        await client.query(
          `INSERT INTO permission_rules (id, organization_id, rule_id, version, layer, effect, name, operations,
                                         channels, examples, installation_id, created_by_actor_id)
           VALUES ($1, $2, $3, 1, 'organization', 'act', 'Granted', $4, '{}', '[]', $5, $6)`,
          [
            uuidv7(),
            fx.A.id,
            uuidv7(),
            ["generate-cases-audit-package"],
            app.id,
            fx.A.systemActorId,
          ],
        );
      });
      for (const statement of block("-- eow-c backfill: actor_grants project.export"))
        await client.query(statement);
      await staged(["actor_grants"], async () => {
        const held = await client.query<{ project_id: string }>(
          "SELECT project_id FROM actor_grants WHERE actor_id = $1 AND permission = 'project.export' AND revoked_at IS NULL",
          [app?.actor_id],
        );
        expect(held.rows.map((r) => r.project_id).sort()).toEqual(
          [...(app?.project_ids ?? [])].sort(),
        );
      });
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
