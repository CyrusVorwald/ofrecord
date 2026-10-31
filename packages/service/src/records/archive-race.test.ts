import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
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
   * Holds the Record as the Undo does, `FOR UPDATE`, starts `writer`, waits until it waits on that
   * lock, then archives the Record as the Undo does and commits; answers the writer's refusal.
   */
  async function afterUndo(recordId: string, writer: () => Promise<unknown>) {
    const held = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const undo = h.inContext("admin", async (ctx) => {
      await ctx.tx.execute(sql`SELECT id FROM records WHERE id = ${recordId} FOR UPDATE`);
      held.resolve();
      await go.promise;
      await ctx.tx.execute(
        sql`UPDATE records SET archived_at = ${ctx.now}, updated_at = ${ctx.now} WHERE id = ${recordId}`,
      );
    });
    await held.promise;
    const writing = failure(writer());
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    go.resolve();
    await undo;
    return writing;
  }

  it("refuses a reference that waited on the Undo, as a reference to no record", async () => {
    const { recordId } = await imported("Made 2");
    const refused = await afterUndo(recordId, () =>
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
    const { recordId } = await imported("Made 3");
    const refused = await afterUndo(recordId, () =>
      h.run("update-records", "admin", {
        records: [{ record_id: otherId, values: { parent: { record_id: recordId } } }],
      }),
    );
    expect(refused).toMatchObject({ code: "invalid" });
  });

  it("refuses a comment that waited on the Undo, the Record not found", async () => {
    const { recordId } = await imported("Made 4");
    const refused = await afterUndo(recordId, () =>
      h.run("create-comment", "admin", { record_id: recordId, body: "Checked." }),
    );
    expect(refused).toMatchObject({ code: "not_found" });
  });

  it("refuses a change to the Record itself that waited on the Undo", async () => {
    const { recordId } = await imported("Made 5");
    const refused = await afterUndo(recordId, () =>
      h.run("update-record", "admin", { record_id: recordId, values: { name: "Late" } }),
    );
    expect(refused).toMatchObject({ code: "not_found" });
  });
});
