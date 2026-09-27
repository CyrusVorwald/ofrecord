import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs, insertStatement } from "./testing/session.ts";

describe.skipIf(!databaseUrl())("triggers", () => {
  let client: Client;
  let fx: Fixture;
  const admin = () => actingAs(client, fx.A.admin);
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  /** A new Organization-level row of A, created by its Admin; fails when the insert does. */
  async function fresh(table: "attributes" | "records", row: Record<string, unknown>) {
    const id = uuidv7();
    const state = await admin().insert(table, {
      id,
      organization_id: fx.A.id,
      project_id: null,
      created_by_actor_id: fx.A.adminActorId,
      ...row,
    });
    expect(state).toBeNull();
    return id;
  }

  const newAttribute = (isUnique = false) =>
    fresh("attributes", {
      owner_kind: "object",
      object_id: fx.A.partyObjectId,
      name: "Code",
      slug: `code-${uuidv7().slice(-6)}`,
      type: "text",
      is_unique: isUnique,
    });

  const newRecord = () => fresh("records", { object_id: fx.A.partyObjectId });

  const valueRow = (attributeId: string, recordId: string, value: string) => ({
    id: uuidv7(),
    organization_id: fx.A.id,
    project_id: null,
    attribute_id: attributeId,
    record_id: recordId,
    value: JSON.stringify(value),
    channel: "web",
    created_by_actor_id: fx.A.adminActorId,
  });

  const insertValue = async (attributeId: string, recordId: string, value: string) => {
    const row = valueRow(attributeId, recordId, value);
    return { id: row.id, state: await admin().insert("attribute_values", row) };
  };

  const close = (valueId: string) =>
    admin().updater("attribute_values", valueId)("active_until = now()");

  const flags = (attributeId: string) =>
    admin().rows<{ id: string; enforced_unique: boolean; active_until: Date | null }>(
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
    expect(await close(first.id)).toBeNull();
    expect((await insertValue(unique, r2, "dup")).state).toBeNull();
  });

  it("turning uniqueness on fails while duplicates exist and flags current rows otherwise", async () => {
    const attribute = await newAttribute(false);
    const r1 = await newRecord();
    const r2 = await newRecord();
    const a = await insertValue(attribute, r1, "same");
    await insertValue(attribute, r2, "same");
    const setUnique = (on: boolean) =>
      admin().updater("attributes", attribute)("is_unique = $2", [on]);
    expect(await setUnique(true)).toBe("23505");
    await close(a.id);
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
    const { text, values } = insertStatement("attribute_values", {
      ...valueRow(fx.A.partyNameAttributeId, fx.B.partyRecordId, "x"),
      organization_id: fx.B.id,
      created_by_actor_id: fx.B.adminActorId,
    });
    expect(await actingAs(client, fx.B.admin).error(text, values)).toBe(
      "The attribute for this value cannot be found.",
    );
  });

  it("refuses an interval that closes before it started", async () => {
    const attribute = await newAttribute(false);
    const record = await newRecord();
    const v = await insertValue(attribute, record, "x");
    expect(
      await admin().updater(
        "attribute_values",
        v.id,
      )("active_until = active_from - interval '1 day'"),
    ).toBe("23514");
  });

  it("maintains updated_at on every update", async () => {
    const [project] = fx.A.projects;
    const updatedAt = async () =>
      (
        await admin().one<{ updated_at: Date }>("SELECT updated_at FROM projects WHERE id = $1", [
          project.id,
        ])
      ).updated_at.getTime();
    const before = await updatedAt();
    expect(
      await admin().updater("projects", project.id)("name = 'Renamed', updated_at = '2000-01-01'"),
    ).toBeNull();
    expect(await updatedAt()).toBeGreaterThan(before);
  });

  describe("an event naming a Case", () => {
    const b = () => actingAs(client, fx.B.admin);
    const event = (id: string, projectId: string | null, type = "case.ended") =>
      b().insert("events", {
        id,
        organization_id: fx.B.id,
        project_id: projectId,
        type,
        subject_id: fx.B.projects[0].caseId,
        case_id: fx.B.projects[0].caseId,
        payload: {},
        created_by_actor_id: fx.B.adminActorId,
      });
    const storedProject = async (id: string) =>
      (
        await b().one<{ project_id: string | null }>(
          "SELECT project_id FROM events WHERE id = $1",
          [id],
        )
      ).project_id;

    it("is refused when its Project is not its Case's", async () => {
      const [mine, other] = fx.B.projects;
      expect(await event(uuidv7(), other.id)).toBe("23514");
      expect(await event(uuidv7(), null)).toBe("23514");
      const id = uuidv7();
      expect(await event(id, mine.id)).toBeNull();
      expect(await storedProject(id)).toBe(mine.id);
    });

    it("must name its Case when it is about a Case, an Assignment, or Evidence", async () => {
      for (const type of ["case.ended", "assignment.created", "evidence.added"]) {
        expect(
          await b().insert("events", {
            id: uuidv7(),
            organization_id: fx.B.id,
            project_id: fx.B.projects[0].id,
            type,
            subject_id: fx.B.projects[0].caseId,
            case_id: null,
            payload: {},
            created_by_actor_id: fx.B.adminActorId,
          }),
          type,
        ).toBe("23514");
      }
    });
  });

  it("refuses an Assignment that names both an Actor and a Role", async () => {
    const [p] = fx.A.projects;
    const assignment = (overrides: Record<string, unknown>) =>
      admin().insert("assignments", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: p.id,
        case_id: p.caseId,
        case_requirement_id: p.caseRequirementId,
        created_by_actor_id: fx.A.adminActorId,
        ...overrides,
      });
    expect(
      await assignment({ assignee_actor_id: fx.A.adminActorId, assignee_role: "Finance" }),
    ).toBe("23514");
    expect(await assignment({ assignee_actor_id: null, assignee_role: "Finance" })).toBeNull();
  });

  it("requires a failure reason exactly when a version fails", async () => {
    const set = actingAs(client, fx.B.admin).updater(
      "document_versions",
      fx.B.projects[0].documentVersionId,
    );
    expect(await set("status = 'failed'")).toBe("23514");
    expect(await set("failure_reason = 'x'")).toBe("23514");
    expect(await set("status = 'failed', failure_reason = 'Unreadable file.'")).toBeNull();
    expect(await set("status = 'processed', failure_reason = NULL")).toBe("23514");
  });
});
