import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  untilWaiting,
} from "../testing/harness.ts";
import { attributesOfObject, setValues } from "./values.ts";

interface Job {
  id: string;
  plan_version: number;
  counts: { create: number; update: number; skip: number };
  columns: { attribute: string | null }[];
  rows: { record_id: string | null }[];
  kept: { records: number } | null;
  status: string;
}

/**
 * A Record an import made, against its Undo, in two sessions (wave 7, eow-c C1). The Undo locks
 * the Records it archives `FOR UPDATE`; a reference, a case's start and a comment hold the Record
 * they name `FOR KEY SHARE`, which conflicts with it. Whichever commits first decides: a reference
 * that committed first keeps the Record, and one that waited on the Undo finds it gone.
 */
describe.skipIf(!hasDatabase())("an import's Undo against a reference to what it made", () => {
  let h: Harness;
  let objectId: string;
  let otherId: string;
  beforeAll(async () => {
    h = await createHarness();
    objectId = (
      await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Vendor",
        plural_name: "Vendors",
        slug: "vendor",
      })
    ).id;
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Name",
      slug: "name",
      type: "text",
    });
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Parent",
      slug: "parent",
      type: "record_reference",
      config: { object_id: objectId },
    });
    otherId = (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: objectId,
        values: { name: "Other" },
      })
    ).id;
  });
  afterAll(() => h?.close());

  /** An applied import of one new Vendor, answered with the Record it made. */
  async function imported(name: string) {
    const draft = await h.run<Job>("create-import", "admin", {
      object_id: objectId,
      file_name: "vendors.csv",
      text: `Name\n${name}`,
    });
    const job = await h.run<Job>("map-import", "admin", {
      import_id: draft.id,
      mapping: draft.columns.map((c) => c.attribute),
      on_match: "create",
    });
    const applied = await h.run<Job>("apply-import", "admin", {
      import_id: job.id,
      expected: job.counts,
      plan_version: job.plan_version,
    });
    h.clock.advance(1000);
    return { job: applied, recordId: applied.rows[0]?.record_id as string };
  }

  const archivedAt = (id: string) =>
    h.sql("system", (tx) =>
      one<{ archived_at: Date | null }>(tx, sql`SELECT archived_at FROM records WHERE id = ${id}`),
    );

  it("keeps the Record when a reference to it committed while the Undo waited", async () => {
    const { job, recordId } = await imported("Made 1");
    const held = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    // The reference is written as `update-record` writes it, by `setValues`, and held open.
    const reference = h.inContext("admin", async (ctx) => {
      const attributes = await attributesOfObject(ctx.tx, objectId);
      await setValues(
        ctx.tx,
        { ...scopeOf(ctx), now: ctx.now, channel: "web", projectId: h.organization.projectId },
        { record_id: otherId },
        attributes,
        { parent: { record_id: recordId } },
      );
      held.resolve();
      await go.promise;
    });
    await held.promise;
    const undo = h.run<Job>("undo-import", "admin", { import_id: job.id });
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    go.resolve();
    await reference;
    const undone = await undo;
    expect(undone.kept?.records).toBe(1);
    expect((await archivedAt(recordId))?.archived_at).toBeNull();
  });

  /**
   * Runs the import's real Undo and holds it at its end, once it holds its Records: the Undo writes
   * its events last, under the Organization's events lock, which this holds meanwhile. Starts
   * `writer`, waits until it waits on the Undo's lock, then lets the Undo commit; answers the
   * writer's refusal.
   */
  async function afterUndo(job: Job, writer: () => Promise<unknown>) {
    const held = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const events = h.inContext("admin", async (ctx) => {
      await lockTx(ctx.tx, "events", h.organization.organizationId);
      held.resolve();
      await go.promise;
    });
    await held.promise;
    const undo = h.run<Job>("undo-import", "admin", { import_id: job.id });
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    const writing = failure(writer());
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, 2);
    go.resolve();
    await events;
    expect((await undo).kept?.records).toBe(0);
    return writing;
  }

  it("refuses a reference that waited on the Undo, as a reference to no record", async () => {
    const { job, recordId } = await imported("Made 2");
    const refused = await afterUndo(job, () =>
      h.run("update-record", "admin", {
        record_id: otherId,
        values: { parent: { record_id: recordId } },
      }),
    );
    expect(refused).toMatchObject({
      code: "invalid",
      details: { issues: [{ path: ["values", "parent"] }] },
    });
  });

  it("refuses the same in a change of several records", async () => {
    const { job, recordId } = await imported("Made 3");
    const refused = await afterUndo(job, () =>
      h.run("update-records", "admin", {
        records: [{ record_id: otherId, values: { parent: { record_id: recordId } } }],
      }),
    );
    expect(refused).toMatchObject({ code: "invalid" });
  });

  it("refuses a comment that waited on the Undo, the Record not found", async () => {
    const { job, recordId } = await imported("Made 4");
    const refused = await afterUndo(job, () =>
      h.run("create-comment", "admin", { record_id: recordId, body: "Checked." }),
    );
    expect(refused).toMatchObject({ code: "not_found" });
  });

  it("refuses a change to the Record itself that waited on the Undo", async () => {
    const { job, recordId } = await imported("Made 5");
    const refused = await afterUndo(job, () =>
      h.run("update-record", "admin", { record_id: recordId, values: { name: "Late" } }),
    );
    expect(refused).toMatchObject({ code: "not_found" });
    // Its last change is the Undo's instant, the values' clock, not the database's (final review C28).
    const stamped = await h.sql("system", (tx) =>
      one<{ same: boolean }>(
        tx,
        sql`SELECT updated_at = archived_at AS same FROM records WHERE id = ${recordId}`,
      ),
    );
    expect(stamped?.same).toBe(true);
  });

  // eow-c review M2: the Undo locks every Record it touches in one statement, in id order, as a
  // bulk edit does; a newer Record it made and an older one it updated, locked made-first, would
  // deadlock against a bulk edit holding the older one and wanting the newer.
  it("locks what it made and what it updated in id order, so a bulk edit holding the older one finishes first", async () => {
    const older = (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: objectId,
        values: { name: "Older" },
      })
    ).id;
    h.clock.advance(1000);
    const draft = await h.run<Job>("create-import", "admin", {
      object_id: objectId,
      file_name: "both.csv",
      text: `Record ID,Name\n${older},Older renamed\n,Newer`,
    });
    const job = await h.run<Job>("map-import", "admin", {
      import_id: draft.id,
      mapping: draft.columns.map((c) => c.attribute),
      on_match: "update",
    });
    const applied = await h.run<Job>("apply-import", "admin", {
      import_id: job.id,
      expected: job.counts,
      plan_version: job.plan_version,
    });
    h.clock.advance(1000);
    const newer = applied.rows.find((r) => r.record_id !== older)?.record_id as string;
    expect(newer > older).toBe(true);
    const holding = Promise.withResolvers<void>();
    const next = Promise.withResolvers<void>();
    // A bulk edit's locks, taken as `update-records` takes them, in id order, one at a time.
    const bulk = h.inContext("admin", async (ctx) => {
      await ctx.tx.execute(sql`SELECT id FROM records WHERE id = ${older} FOR UPDATE`);
      holding.resolve();
      await next.promise;
      await ctx.tx.execute(sql`SELECT id FROM records WHERE id = ${newer} FOR UPDATE`);
    });
    await holding.promise;
    const undo = h.run<Job>("undo-import", "admin", { import_id: applied.id });
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    next.resolve();
    await bulk;
    expect((await undo).status).toBe("undone");
  });

  // eow-c review 4: another import's apply reads the records it updates unlocked in its plan; one
  // the Undo archived while it waited for the lock refuses the apply, which writes nothing to it.
  it("refuses an import's apply that waited on the Undo of the record it updates", async () => {
    const { job, recordId } = await imported("Made 6");
    const draft = await h.run<Job>("create-import", "admin", {
      object_id: objectId,
      file_name: "update.csv",
      text: `Record ID,Name\n${recordId},Renamed`,
    });
    const update = await h.run<Job>("map-import", "admin", {
      import_id: draft.id,
      mapping: draft.columns.map((c) => c.attribute),
      on_match: "update",
    });
    expect(update.counts.update).toBe(1);
    const refused = await afterUndo(job, () =>
      h.run("apply-import", "admin", {
        import_id: update.id,
        expected: update.counts,
        plan_version: update.plan_version,
      }),
    );
    expect(refused).toMatchObject({
      code: "conflict",
      message:
        "A record this import updates was archived since the preview. Look over the plan and import again.",
    });
  });

  // eow-c review 5: only the import making a Record names it, so no write marks a Record as an
  // applied import's for its Undo to archive.
  it("refuses a record made by any other write that names an import", async () => {
    const { job } = await imported("Made 7");
    await expect(
      h.sql("admin", (tx) =>
        tx.execute(
          sql`INSERT INTO records (id, organization_id, project_id, object_id, import_id, created_by_actor_id)
              VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${h.organization.projectId}, ${objectId}, ${job.id}, ${h.people.admin.id})`,
        ),
      ),
    ).rejects.toThrow();
  });
});
