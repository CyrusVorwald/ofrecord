import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/** The most a plan of the largest file may take here, logged each run (records-lists review S4). */
const PLAN_BUDGET_MS = 20_000;
const RECORDS = 10_000;
const ROWS = 5_000;

interface Job {
  id: string;
  plan_version: number;
  counts: { create: number; update: number; skip: number };
  possible_duplicates: { count: number } | null;
  columns: { attribute: string | null }[];
}

// The largest file an import takes (5,000 rows) planned against an object of 10,000 records, the
// rows' names matched by the naming attribute's own values: within its budget, and once per change.
describe.skipIf(!hasDatabase())("planning the largest import", () => {
  let h: Harness;
  let objectId: string;
  beforeAll(async () => {
    h = await createHarness();
    objectId = (
      await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Seat",
        plural_name: "Seats",
        slug: "seat",
      })
    ).id;
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Name",
      slug: "name",
      type: "text",
      is_required: true,
    });
    const seed = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { name: "Seed" },
    });
    // Copies of one record, each named "Seat N", written under the admin's session.
    await h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT set_config('statement_timeout', '0', true)`);
      await tx.execute(
        sql`INSERT INTO records (id, organization_id, project_id, object_id, created_at, created_by_actor_id)
            SELECT md5('seat' || g)::uuid, r.organization_id, r.project_id, r.object_id, r.created_at, r.created_by_actor_id
              FROM records r, generate_series(1, ${RECORDS}) g WHERE r.id = ${seed.id}`,
      );
      await tx.execute(
        sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, ordinal, active_from, channel, enforced_unique, created_by_actor_id)
            SELECT gen_random_uuid(), v.organization_id, v.project_id, v.attribute_id, md5('seat' || g)::uuid,
                   to_jsonb('Seat ' || g), 0, v.active_from, v.channel, v.enforced_unique, v.created_by_actor_id
              FROM attribute_values v, generate_series(1, ${RECORDS}) g WHERE v.record_id = ${seed.id}`,
      );
    });
    await h.db.execute(sql`ANALYZE records`);
    await h.db.execute(sql`ANALYZE attribute_values`);
  }, 180_000);
  afterAll(() => h?.close());

  it("plans 5,000 rows against 10,000 records within its budget, and again once per change", async () => {
    // Every other row names a seat already there; the rest are new.
    const names = Array.from({ length: ROWS }, (_, i) =>
      i % 2 === 0 ? `Seat ${i + 1}` : `New seat ${i + 1}`,
    );
    const began = performance.now();
    const job = await h.run<Job>("create-import", "admin", {
      object_id: objectId,
      file_name: "seats.csv",
      text: ["Name", ...names].join("\n"),
    });
    const planned = performance.now() - began;
    console.info(
      `import scale: planned ${ROWS} rows against ${RECORDS} records in ${Math.round(planned)} ms`,
    );
    expect(job.possible_duplicates?.count).toBe(ROWS / 2);
    expect(job.counts).toEqual({ create: ROWS / 2, update: 0, skip: ROWS / 2, left_empty: 0 });
    expect(planned).toBeLessThan(PLAN_BUDGET_MS);
    const again = performance.now();
    const updating = await h.run<Job>("map-import", "admin", {
      import_id: job.id,
      mapping: ["name"],
      on_match: "update",
    });
    const replanned = performance.now() - again;
    console.info(`import scale: planned again in ${Math.round(replanned)} ms`);
    expect(updating.counts).toEqual({ create: ROWS / 2, update: ROWS / 2, skip: 0, left_empty: 0 });
    expect(replanned).toBeLessThan(PLAN_BUDGET_MS);
  }, 120_000);
});
