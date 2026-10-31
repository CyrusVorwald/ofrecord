import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseCode } from "../errors.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, untilWaiting } from "../testing/harness.ts";
import { lockedUniqueness } from "./values.ts";

/**
 * A value's uniqueness flag against a concurrent change of its Attribute's uniqueness (migration
 * 0149, eow-b review N1): the writers send the flag they read, and the table's check refuses one
 * that is not the Attribute's when the statement ends. Read locked, a change waits for the write;
 * read plainly, as the writers did before, a change that commits in between fails the write.
 */
describe.skipIf(!hasDatabase())("a value's uniqueness against a change of its Attribute", () => {
  let h: Harness;
  let attributeId: string;
  let recordId: string;
  beforeAll(async () => {
    h = await createHarness();
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Badge",
      plural_name: "Badges",
      slug: "badge",
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Name",
      slug: "name",
      type: "text",
    });
    attributeId = (
      await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: object.id,
        name: "Code",
        slug: "code",
        type: "text",
      })
    ).id;
    recordId = (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: object.id,
        values: { name: "Badge 1" },
      })
    ).id;
  });
  afterAll(() => h?.close());

  /** Writes one value of Code on the Record with `flag`, as the writers write it. */
  const write = (tx: Tx, flag: boolean | undefined, value: string) =>
    tx.execute(
      sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, ordinal, active_from, channel, enforced_unique, created_by_actor_id)
          SELECT ${uuidv7()}, r.organization_id, r.project_id, ${attributeId}, r.id, ${JSON.stringify(value)}::jsonb, 0, now(), 'web', ${flag}, ${h.people.admin.id}
            FROM records r WHERE r.id = ${recordId}`,
    );
  const makeUnique = (on: boolean) =>
    h.run("update-attribute", "admin", { attribute_id: attributeId, is_unique: on });
  const flags = () =>
    h.sql("admin", (tx) =>
      rows<{ enforced_unique: boolean }>(
        tx,
        sql`SELECT enforced_unique FROM attribute_values WHERE attribute_id = ${attributeId} AND active_until IS NULL`,
      ),
    );

  it("makes a change of uniqueness wait for a write that read its flag locked", async () => {
    const read = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const writer = h.inContext("admin", async (ctx) => {
      const uniqueness = await lockedUniqueness(ctx.tx, [attributeId]);
      read.resolve();
      await go.promise;
      await write(ctx.tx, uniqueness.get(attributeId), "A-1");
    });
    await read.promise;
    const change = makeUnique(true);
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    go.resolve();
    await writer;
    await change;
    // The change ran after the write, and flagged its value as every current one.
    expect((await flags()).map((r) => r.enforced_unique)).toEqual([true]);
    await makeUnique(false);
  });

  it("fails a write whose flag was read plainly before a change committed, which the lock prevents", async () => {
    const read = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const writer = h.inContext("admin", async (ctx) => {
      const found = await one<{ is_unique: boolean }>(
        ctx.tx,
        sql`SELECT is_unique FROM attributes WHERE id = ${attributeId}`,
      );
      read.resolve();
      await go.promise;
      await write(ctx.tx, found?.is_unique, "A-2");
    });
    await read.promise;
    await makeUnique(true);
    go.resolve();
    const failed = await writer.then(
      () => null,
      (error: unknown) => databaseCode(error),
    );
    expect(failed).toBe("23514");
    await makeUnique(false);
  });
});
