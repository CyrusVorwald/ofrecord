import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { rows, sqlState, withRole } from "./testing/session.ts";

const APP = "ofrecord_app";

describe.skipIf(!databaseUrl())("triggers", () => {
  let client: Client;
  let fx: Fixture;
  const session = () => ({ actorId: fx.A.adminActorId, organizationId: fx.A.id });
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  async function newAttribute(isUnique = false) {
    const id = uuidv7();
    await withRole(client, APP, session(), (c) =>
      c.query(
        "INSERT INTO attributes (id, organization_id, project_id, owner_kind, object_id, name, slug, type, is_unique, created_by_actor_id) VALUES ($1, $2, NULL, 'object', $3, 'Code', $4, 'text', $5, $6)",
        [id, fx.A.id, fx.A.partyObjectId, `code-${id.slice(-6)}`, isUnique, fx.A.adminActorId],
      ),
    );
    return id;
  }

  async function newRecord() {
    const id = uuidv7();
    await withRole(client, APP, session(), (c) =>
      c.query(
        "INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id) VALUES ($1, $2, NULL, $3, $4)",
        [id, fx.A.id, fx.A.partyObjectId, fx.A.adminActorId],
      ),
    );
    return id;
  }

  const insertValue = (attributeId: string, recordId: string, value: string) => {
    const id = uuidv7();
    return sqlState(
      client,
      APP,
      session(),
      "INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, channel, created_by_actor_id) VALUES ($1, $2, NULL, $3, $4, $5, 'web', $6)",
      [id, fx.A.id, attributeId, recordId, JSON.stringify(value), fx.A.adminActorId],
    ).then((state) => ({ id, state }));
  };

  const flags = (attributeId: string) =>
    rows<{ id: string; enforced_unique: boolean; active_until: Date | null }>(
      client,
      APP,
      session(),
      "SELECT id, enforced_unique, active_until FROM attribute_values WHERE attribute_id = $1 ORDER BY id",
      [attributeId],
    );

  it("copies uniqueness from the Attribute on insert", async () => {
    const plain = await newAttribute(false);
    const unique = await newAttribute(true);
    const record = await newRecord();
    expect((await insertValue(plain, record, "x")).state).toBeNull();
    expect((await insertValue(unique, record, "x")).state).toBeNull();
    expect((await flags(plain)).map((r) => r.enforced_unique)).toEqual([false]);
    expect((await flags(unique)).map((r) => r.enforced_unique)).toEqual([true]);
  });

  it("refuses a duplicate current value on a unique Attribute and allows it once closed", async () => {
    const unique = await newAttribute(true);
    const r1 = await newRecord();
    const r2 = await newRecord();
    const first = await insertValue(unique, r1, "dup");
    expect(first.state).toBeNull();
    expect((await insertValue(unique, r2, "dup")).state).toBe("23505");
    expect((await insertValue(unique, r2, "other")).state).toBeNull();
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE attribute_values SET active_until = now() WHERE id = $1",
        [first.id],
      ),
    ).toBeNull();
    expect((await insertValue(unique, r2, "dup")).state).toBeNull();
  });

  it("turning uniqueness on fails while duplicates exist and flags current rows otherwise", async () => {
    const attribute = await newAttribute(false);
    const r1 = await newRecord();
    const r2 = await newRecord();
    const a = await insertValue(attribute, r1, "same");
    await insertValue(attribute, r2, "same");
    const setUnique = (on: boolean) =>
      sqlState(client, APP, session(), "UPDATE attributes SET is_unique = $2 WHERE id = $1", [
        attribute,
        on,
      ]);
    expect(await setUnique(true)).toBe("23505");
    await sqlState(
      client,
      APP,
      session(),
      "UPDATE attribute_values SET active_until = now() WHERE id = $1",
      [a.id],
    );
    expect(await setUnique(true)).toBeNull();
    const after = await flags(attribute);
    expect(after.find((r) => r.id === a.id)?.enforced_unique).toBe(false);
    expect(after.filter((r) => r.active_until === null).map((r) => r.enforced_unique)).toEqual([
      true,
    ]);
    expect((await insertValue(attribute, r1, "same")).state).toBe("23505");
    expect(await setUnique(false)).toBeNull();
    expect((await flags(attribute)).every((r) => r.enforced_unique === false)).toBe(true);
  });

  it("refuses a value whose Attribute the session cannot see", async () => {
    const other = { actorId: fx.B.adminActorId, organizationId: fx.B.id };
    try {
      await withRole(client, APP, other, (c) =>
        c.query(
          "INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, channel, created_by_actor_id) VALUES ($1, $2, NULL, $3, $4, '\"x\"', 'web', $5)",
          [uuidv7(), fx.B.id, fx.A.partyNameAttributeId, fx.B.partyRecordId, fx.B.adminActorId],
        ),
      );
      expect.unreachable("insert should fail");
    } catch (error) {
      expect((error as Error).message).toBe("The attribute for this value cannot be found.");
    }
  });

  it("refuses an interval that closes before it started", async () => {
    const attribute = await newAttribute(false);
    const record = await newRecord();
    const v = await insertValue(attribute, record, "x");
    expect(
      await sqlState(
        client,
        APP,
        session(),
        "UPDATE attribute_values SET active_until = active_from - interval '1 day' WHERE id = $1",
        [v.id],
      ),
    ).toBe("23514");
  });

  it("has the updated_at trigger on every table that carries the column", async () => {
    const columns = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'updated_at' ORDER BY table_name`,
    );
    const triggered = await client.query<{ event_object_table: string }>(
      `SELECT DISTINCT event_object_table FROM information_schema.triggers
        WHERE trigger_schema = 'public' AND event_manipulation = 'UPDATE'
          AND action_statement LIKE '%set_updated_at()%'`,
    );
    const have = new Set(triggered.rows.map((r) => r.event_object_table));
    const missing = columns.rows.map((r) => r.table_name).filter((t) => !have.has(t));
    expect(columns.rows.length).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });

  it("maintains updated_at on every update", async () => {
    const before = await rows<{ updated_at: Date }>(
      client,
      APP,
      session(),
      "SELECT updated_at FROM projects WHERE id = $1",
      [fx.A.projects[0]?.id],
    );
    await withRole(client, APP, session(), (c) =>
      c.query("UPDATE projects SET name = 'Renamed', updated_at = '2000-01-01' WHERE id = $1", [
        fx.A.projects[0]?.id,
      ]),
    );
    const after = await rows<{ updated_at: Date }>(
      client,
      APP,
      session(),
      "SELECT updated_at FROM projects WHERE id = $1",
      [fx.A.projects[0]?.id],
    );
    expect(after[0]?.updated_at.getTime()).toBeGreaterThan(before[0]?.updated_at.getTime() ?? 0);
  });

  it("requires a failure reason exactly when a version fails", async () => {
    const id = (fx.B.projects[0] as Fixture["B"]["projects"][number]).documentVersionId;
    const s = { actorId: fx.B.adminActorId, organizationId: fx.B.id };
    const set = (sql: string) =>
      sqlState(client, APP, s, `UPDATE document_versions SET ${sql} WHERE id = $1`, [id]);
    expect(await set("status = 'failed'")).toBe("23514");
    expect(await set("failure_reason = 'x'")).toBe("23514");
    expect(await set("status = 'failed', failure_reason = 'Unreadable file.'")).toBeNull();
    expect(await set("status = 'processed', failure_reason = NULL")).toBe("23514");
  });
});
