import { type Client, DatabaseError } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { type ActingAs, actingAs } from "./testing/session.ts";

/**
 * A value's owner and Attribute (`attribute_values_check_scope`, `sql/guards.sql`): every refusal the row-level owner-scope and
 * uniqueness triggers made, made the same way by the statement-level check, one row at a time and
 * among other rows in one statement. Each answer is the SQLSTATE and message the statement failed
 * with, or null.
 */
describe.skipIf(!databaseUrl())("the scope of an attribute value", () => {
  let client: Client;
  let fx: Fixture;
  const adminA = () => actingAs(client, fx.A.admin);
  const adminB = () => actingAs(client, fx.B.admin);
  const limited = () => actingAs(client, fx.B.limited.session);
  /** What each of B's sessions sees, read once. */
  let seen: { records: string[]; cases: string[]; attributes: string[] };
  /** B's first Project's Record, Case and an Attribute, each one B's limited Member cannot see. */
  let hidden: { recordId: string; caseId: string; attributeId: string };
  /** An Attribute of B's Party object, which every session of B sees. */
  let partyName: string;

  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
    partyName = fx.B.partyNameAttributeId;
    seen = {
      records: await limited().ids("records"),
      cases: await limited().ids("cases"),
      attributes: await limited().ids("attributes"),
    };
    const unseen = async (table: "records" | "cases" | "attributes", where = "true") =>
      (await adminB().rows<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY id`))
        .map((r) => r.id)
        .find((id) => !seen[table].includes(id)) as string;
    const p = fx.B.limited.projectId;
    hidden = {
      recordId: await unseen("records", `project_id = '${p}'`),
      caseId: await unseen("cases", `project_id = '${p}'`),
      attributeId: await unseen("attributes"),
    };
    expect(Object.values(hidden).every(Boolean)).toBe(true);
  });
  afterAll(async () => {
    await client?.end();
  });

  type Answer = { code: string; message: string } | null;
  /** Inserts `rows` in one statement as `as`, rolled back; how it failed, or null. */
  async function insert(as: ActingAs, rows: Record<string, unknown>[]): Promise<Answer> {
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const values: unknown[] = [];
    const tuples = rows.map(
      (r) =>
        `(${columns
          .map((c) => {
            if (!(c in r)) return "DEFAULT";
            values.push(r[c]);
            return `$${values.length}`;
          })
          .join(", ")})`,
    );
    try {
      await as.tx(
        (c) =>
          c.query(
            `INSERT INTO attribute_values (${columns.join(", ")}) VALUES ${tuples.join(", ")}`,
            values,
          ),
        { commit: false },
      );
      return null;
    } catch (error) {
      if (!(error instanceof DatabaseError)) throw error;
      return { code: error.code as string, message: error.message };
    }
  }

  /** A value of B, by its Admin unless `by` is given, for `owner`, of `attribute`. */
  const valueOfB = (
    owner: { record_id: string } | { case_id: string },
    projectId: string | null,
    attributeId = partyName,
    by = fx.B.adminActorId,
  ) => ({
    id: uuidv7(),
    organization_id: fx.B.id,
    project_id: projectId,
    attribute_id: attributeId,
    ...owner,
    value: JSON.stringify("x"),
    channel: "web",
    created_by_actor_id: by,
  });
  const byLimited = (owner: { record_id: string } | { case_id: string }, attributeId = partyName) =>
    valueOfB(owner, fx.B.limited.projectId, attributeId, fx.B.limited.actorId);
  /** A good value of the limited Member, on their own Record. */
  const good = () => byLimited({ record_id: fx.B.limited.loose.recordId });

  const notFound = (what: string) => ({
    code: "23503",
    message: `The ${what} this row belongs to cannot be found.`,
  });
  const elsewhere = (what: string) => ({
    code: "23514",
    message: `This row must be in the same organization and project as its ${what}.`,
  });
  const noAttribute = {
    code: "23503",
    message: "The attribute for this value cannot be found.",
  };

  it("takes a value whose owner and Attribute the session sees, alone and in a statement of many", async () => {
    expect(await insert(limited(), [good()])).toBeNull();
    expect(await insert(limited(), [good(), good(), good()])).toBeNull();
  });

  it("refuses a value of a Record or a Case the session cannot see as not found", async () => {
    expect(seen.records).not.toContain(hidden.recordId);
    expect(await insert(limited(), [byLimited({ record_id: hidden.recordId })])).toEqual(
      notFound("record"),
    );
    expect(await insert(limited(), [byLimited({ case_id: hidden.caseId })])).toEqual(
      notFound("case"),
    );
    expect(await insert(limited(), [good(), byLimited({ record_id: hidden.recordId })])).toEqual(
      notFound("record"),
    );
    expect(await insert(limited(), [good(), byLimited({ case_id: hidden.caseId })])).toEqual(
      notFound("case"),
    );
  });

  it("refuses a value in another Project, or none, than its Record's or Case's", async () => {
    const [p1, p2] = fx.B.projects;
    expect(await insert(adminB(), [valueOfB({ record_id: p1.recordId }, p2.id)])).toEqual(
      elsewhere("record"),
    );
    expect(await insert(adminB(), [valueOfB({ record_id: p1.recordId }, null)])).toEqual(
      elsewhere("record"),
    );
    expect(await insert(adminB(), [valueOfB({ record_id: fx.B.partyRecordId }, p1.id)])).toEqual(
      elsewhere("record"),
    );
    expect(await insert(adminB(), [valueOfB({ case_id: p1.caseId }, p2.id)])).toEqual(
      elsewhere("case"),
    );
    expect(
      await insert(adminB(), [
        valueOfB({ case_id: p1.caseId }, p1.id),
        valueOfB({ record_id: p1.recordId }, p2.id),
      ]),
    ).toEqual(elsewhere("record"));
  });

  it("refuses a value of an Attribute the session cannot see as not found", async () => {
    expect(seen.attributes).not.toContain(hidden.attributeId);
    const owned = { record_id: fx.B.limited.loose.recordId };
    expect(await insert(limited(), [byLimited(owned, hidden.attributeId)])).toEqual(noAttribute);
    expect(await insert(limited(), [good(), byLimited(owned, hidden.attributeId)])).toEqual(
      noAttribute,
    );
  });

  it("names the first row it refuses, its owner before its Attribute, as the row triggers did", async () => {
    const owned = { record_id: fx.B.limited.loose.recordId };
    const badAttribute = byLimited(owned, hidden.attributeId);
    const badOwner = byLimited({ record_id: hidden.recordId });
    const both = byLimited({ record_id: hidden.recordId }, hidden.attributeId);
    expect(await insert(limited(), [badAttribute, badOwner])).toEqual(noAttribute);
    expect(await insert(limited(), [badOwner, badAttribute])).toEqual(notFound("record"));
    expect(await insert(limited(), [both])).toEqual(notFound("record"));
  });

  /**
   * The one change: an owner or an Attribute of another Organization, or none at all, also breaks
   * the row's foreign key, which Postgres checks before an after-statement trigger runs, so the
   * refusal is the same SQLSTATE in the foreign key's own words. The row triggers ran before it
   * and said "cannot be found". Neither is shown to anyone: the service checks first.
   */
  const foreignKey = (column: string) => ({
    code: "23503",
    message: `insert or update on table "attribute_values" violates foreign key constraint "attribute_values_${column}_fk"`,
  });

  it("refuses an owner or an Attribute of another Organization, or none at all, by its foreign key", async () => {
    const ofA = fx.A.projects[0];
    const answers = [
      await insert(adminB(), [valueOfB({ record_id: ofA.recordId }, null)]),
      await insert(adminB(), [valueOfB({ record_id: uuidv7() }, null)]),
      await insert(adminB(), [valueOfB({ case_id: ofA.caseId }, null)]),
      await insert(adminB(), [
        valueOfB({ record_id: fx.B.partyRecordId }, null, fx.A.partyNameAttributeId),
      ]),
      await insert(adminB(), [valueOfB({ record_id: fx.B.partyRecordId }, null, uuidv7())]),
    ];
    expect(answers).toEqual([
      foreignKey("record_id"),
      foreignKey("record_id"),
      foreignKey("case_id"),
      foreignKey("attribute_id"),
      foreignKey("attribute_id"),
    ]);
  });

  it("copies uniqueness from the Attribute when the writer leaves it out", async () => {
    const id = uuidv7();
    await adminA().tx(
      async (c) => {
        await c.query(
          `INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, record_id, value, channel, created_by_actor_id)
           VALUES ($1, $2, NULL, $3, $4, '"y"', 'web', $5)`,
          [id, fx.A.id, fx.A.partyNameAttributeId, fx.A.partyRecordId, fx.A.adminActorId],
        );
        const { rows } = await c.query<{ enforced_unique: boolean; is_unique: boolean }>(
          `SELECT v.enforced_unique, a.is_unique FROM attribute_values v
             JOIN attributes a ON a.id = v.attribute_id WHERE v.id = $1`,
          [id],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]?.enforced_unique).toBe(rows[0]?.is_unique);
      },
      { commit: false },
    );
  });

  it("refuses a value whose uniqueness is not its Attribute's, which only a writer that sets it can send", async () => {
    const owned = { record_id: fx.B.limited.loose.recordId };
    const { is_unique } = await adminB().one<{ is_unique: boolean }>(
      "SELECT is_unique FROM attributes WHERE id = $1",
      [partyName],
    );
    const wrong = !is_unique;
    expect(await insert(limited(), [{ ...byLimited(owned), enforced_unique: wrong }])).toEqual({
      code: "23514",
      message: "A value must be unique exactly when its attribute is.",
    });
    expect(await insert(limited(), [{ ...byLimited(owned), enforced_unique: !wrong }])).toBeNull();
  });

  it("closes a value, alone and many in one statement", async () => {
    const state = await adminA().tx(
      (c) =>
        c.query(
          "UPDATE attribute_values SET active_until = now() WHERE attribute_id = $1 AND active_until IS NULL",
          [fx.A.partyNameAttributeId],
        ),
      { commit: false },
    );
    expect(state.rowCount).toBeGreaterThan(0);
  });
});
