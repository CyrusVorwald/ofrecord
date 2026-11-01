import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { databaseCode } from "../errors.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, untilWaiting } from "../testing/harness.ts";

/**
 * A value's uniqueness flag against a concurrent change of its Attribute's uniqueness (migration
 * 0150, eow-b review N1, R2-S1): each writer sends the flag it read, and the table's check refuses
 * one that is not the Attribute's when the statement ends. Each writer reads it `FOR KEY SHARE`
 * before it closes or writes any value, so a change that holds the Attribute, as `update-attribute`
 * holds it `FOR UPDATE`, makes the writer wait, and the change's own update of the current values
 * never waits on the writer: nothing the writer closed, and no Record it holds, since that update
 * closes nothing and so touches no Record (`records_touch_closed`). No deadlock, and the flag is fresh.
 */
describe.skipIf(!hasDatabase())("a value's uniqueness against a change of its Attribute", () => {
  let h: Harness;
  let objectId: string;
  let attributeId: string;
  let recordId: string;
  beforeAll(async () => {
    h = await createHarness();
    objectId = (
      await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Badge",
        plural_name: "Badges",
        slug: "badge",
      })
    ).id;
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Name",
      slug: "name",
      type: "text",
    });
    attributeId = (
      await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: objectId,
        name: "Code",
        slug: "code",
        type: "text",
      })
    ).id;
    recordId = (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: objectId,
        values: { name: "Badge 1", code: "A-0" },
      })
    ).id;
  });
  afterAll(() => h?.close());
  // Each test may leave Code unique; the next starts from it not being.
  afterEach(() =>
    h.run("update-attribute", "admin", { attribute_id: attributeId, is_unique: false }),
  );

  const currentFlags = () =>
    h.sql("admin", (tx) =>
      rows<{ enforced_unique: boolean }>(
        tx,
        sql`SELECT enforced_unique FROM attribute_values WHERE attribute_id = ${attributeId} AND active_until IS NULL`,
      ),
    );

  /**
   * Holds Code as `update-attribute` does, starts `writer`, waits until it waits, then makes Code
   * unique, which updates every current value's flag, and commits; answers the writer's outcome.
   */
  async function changeBeside(writer: () => Promise<unknown>) {
    const held = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const change = h.inContext("admin", async (ctx) => {
      await ctx.tx.execute(sql`SELECT id FROM attributes WHERE id = ${attributeId} FOR UPDATE`);
      held.resolve();
      await go.promise;
      await ctx.tx.execute(sql`UPDATE attributes SET is_unique = true WHERE id = ${attributeId}`);
    });
    await held.promise;
    const writing = writer();
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    go.resolve();
    await change;
    await writing;
  }

  it("update-record waits for the change with nothing closed, then writes the fresh flag", async () => {
    await changeBeside(() =>
      h.run("update-record", "admin", { record_id: recordId, values: { code: "A-1" } }),
    );
    expect((await currentFlags()).map((r) => r.enforced_unique)).toEqual([true]);
  });

  // With records-lists part 5's trigger, a value written or closed touches its Record; the change's
  // own update of the flags closes nothing, so it locks no Record, and a writer that holds its
  // Records while it waits for the Attribute never deadlocks against it (`records_touch_closed`).
  it("update-records waits for the change holding its Records, and neither deadlocks", async () => {
    await changeBeside(() =>
      h.run("update-records", "admin", {
        records: [{ record_id: recordId, values: { code: "A-3" } }],
      }),
    );
    expect((await currentFlags()).map((r) => r.enforced_unique)).toEqual([true]);
  });

  it("an import's apply waits for the change with nothing closed, then writes the fresh flag", async () => {
    const draft = await h.run<{
      id: string;
      counts: { create: number; update: number; skip: number };
      plan_version: number;
      columns: { attribute: string | null }[];
    }>("create-import", "admin", {
      object_id: objectId,
      file_name: "badges.csv",
      text: "Name,Code\nBadge 1,A-2",
    });
    const job = await h.run<typeof draft>("map-import", "admin", {
      import_id: draft.id,
      mapping: draft.columns.map((c) => c.attribute),
      on_match: "update",
    });
    expect(job.counts.update).toBe(1);
    await changeBeside(() =>
      h.run("apply-import", "admin", {
        import_id: job.id,
        expected: job.counts,
        plan_version: job.plan_version,
      }),
    );
    const values = await h.sql("admin", (tx) =>
      rows<{ value: string; enforced_unique: boolean }>(
        tx,
        sql`SELECT value, enforced_unique FROM attribute_values WHERE attribute_id = ${attributeId} AND active_until IS NULL`,
      ),
    );
    expect(values).toEqual([{ value: "A-2", enforced_unique: true }]);
  });

  /** Writes one value of Code on the Record with `flag`, as a writer would. */
  const write = (tx: Tx, flag: boolean | undefined) =>
    tx.execute(
      sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, ordinal, active_from, channel, enforced_unique, created_by_actor_id)
          SELECT ${uuidv7()}, r.organization_id, r.project_id, ${attributeId}, r.id, '"A-9"'::jsonb, 1, now(), 'web', ${flag}, ${h.people.admin.id}
            FROM records r WHERE r.id = ${recordId}`,
    );

  it("fails a write whose flag was read plainly before a change committed, which the writers' lock prevents", async () => {
    const read = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const writer = h.inContext("admin", async (ctx) => {
      const found = await one<{ is_unique: boolean }>(
        ctx.tx,
        sql`SELECT is_unique FROM attributes WHERE id = ${attributeId}`,
      );
      read.resolve();
      await go.promise;
      await write(ctx.tx, found?.is_unique);
    });
    await read.promise;
    await h.run("update-attribute", "admin", { attribute_id: attributeId, is_unique: true });
    go.resolve();
    expect(
      await writer.then(
        () => null,
        (error: unknown) => databaseCode(error),
      ),
    ).toBe("23514");
  });
});
