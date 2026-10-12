import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkActorBackfill } from "./backfills.ts";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { rowOf } from "./testing/rows.ts";
import { actingAs, insertStatement } from "./testing/session.ts";

describe.skipIf(!databaseUrl())("triggers and check constraints", () => {
  let client: Client;
  let fx: Fixture;
  const admin = () => actingAs(client, fx.A.admin);
  const adminB = () => actingAs(client, fx.B.admin);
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
    expect(await adminB().error(text, values)).toBe(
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

  it("maintains updated_at on every update, whatever is written to it", async () => {
    const { recordId } = fx.A.projects[0];
    const updatedAt = async () =>
      (
        await admin().one<{ updated_at: Date }>("SELECT updated_at FROM records WHERE id = $1", [
          recordId,
        ])
      ).updated_at.getTime();
    const before = await updatedAt();
    expect(await admin().updater("records", recordId)("updated_at = '2000-01-01'")).toBeNull();
    expect(await updatedAt()).toBeGreaterThan(before);
  });

  describe("an event naming a Case", () => {
    const event = (
      id: string,
      projectId: string | null,
      type = "case.ended",
      caseId: string | null = fx.B.projects[0].caseId,
    ) =>
      adminB().insert("events", {
        id,
        organization_id: fx.B.id,
        project_id: projectId,
        type,
        subject_id: fx.B.projects[0].caseId,
        case_id: caseId,
        payload: {},
        created_by_actor_id: fx.B.adminActorId,
      });
    const storedProject = async (id: string) =>
      (
        await adminB().one<{ project_id: string | null }>(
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
        expect(await event(uuidv7(), fx.B.projects[0].id, type, null), type).toBe("23514");
      }
    });
  });

  describe("case participants", () => {
    const lee = () => actingAs(client, fx.B.limited.session);
    const ownCases = async (s: ReturnType<typeof actingAs>) =>
      (await s.rows<{ case_id: string }>("SELECT case_id FROM case_participants")).map(
        (r) => r.case_id,
      );
    const count = async (caseId: string) =>
      (await lee().rows("SELECT id FROM case_participants WHERE case_id = $1", [caseId])).length;

    /** A Case B's Admin starts in B's first Project, with one open Requirement. */
    async function startedByAdmin() {
      const [p] = fx.B.projects;
      const base = {
        organization_id: fx.B.id,
        project_id: p.id,
        created_by_actor_id: fx.B.adminActorId,
      };
      const ids = { caseId: uuidv7(), historyId: uuidv7(), requirementId: uuidv7() };
      for (const [table, row] of [
        [
          "cases",
          {
            id: ids.caseId,
            process_id: p.processId,
            process_version_id: p.processVersionId,
            record_id: p.recordId,
            number: Number.parseInt(ids.caseId.slice(-6), 16),
            title: "Participants",
          },
        ],
        [
          "case_history",
          {
            id: ids.historyId,
            case_id: ids.caseId,
            process_version_id: p.processVersionId,
            sequence: 1,
            command: "start_case",
            actor_id: fx.B.adminActorId,
            subject_actor_id: fx.B.adminActorId,
            authority: "project.write",
            channel: "web",
            requirement_statuses_before: {},
            requirement_statuses_after: { budget: "open" },
          },
        ],
        [
          "case_requirements",
          {
            id: ids.requirementId,
            case_id: ids.caseId,
            requirement_id: "budget",
            kind: "review",
            enforcement: "standard",
            status: "open",
            origin: "definition",
            created_by_history_id: ids.historyId,
          },
        ],
      ] as const) {
        expect(await adminB().insert(table, { ...base, ...row }), table).toBeNull();
      }
      return { ...ids, base };
    }

    it("records the starter, the Actor an Assignment names, and the Actor who decides, once each", async () => {
      const asked = await startedByAdmin();
      expect(await ownCases(adminB())).toContain(asked.caseId);
      expect(await ownCases(lee())).not.toContain(asked.caseId);
      const name = () =>
        adminB().insert("assignments", {
          ...asked.base,
          id: uuidv7(),
          case_id: asked.caseId,
          case_requirement_id: asked.requirementId,
          assignee_actor_id: fx.B.limited.actorId,
        });
      expect(await name()).toBeNull();
      expect(await ownCases(lee())).toContain(asked.caseId);
      // A second Assignment naming them, a reassignment back, adds nothing.
      expect(await name()).toBeNull();
      expect(await count(asked.caseId)).toBe(1);

      const decided = await startedByAdmin();
      const historyId = uuidv7();
      const decisionId = uuidv7();
      await adminB().tx(async (c) => {
        for (const [table, row] of [
          [
            "case_history",
            {
              id: historyId,
              case_id: decided.caseId,
              process_version_id: fx.B.projects[0].processVersionId,
              sequence: 2,
              command: "decide",
              case_requirement_id: decided.requirementId,
              actor_id: fx.B.limited.actorId,
              subject_actor_id: fx.B.limited.actorId,
              authority: "eligibility",
              channel: "web",
              requirement_statuses_before: { budget: "open" },
              requirement_statuses_after: { budget: "satisfied" },
            },
          ],
          [
            "decisions",
            {
              id: decisionId,
              case_id: decided.caseId,
              case_requirement_id: decided.requirementId,
              history_id: historyId,
              requirement_name_snapshot: "Budget review",
              outcome: "Approve",
              effect: "satisfies",
              actor_id: fx.B.limited.actorId,
              actor_display_name_snapshot: "Lee Limited",
              authority: "eligibility",
              channel: "web",
              identification_method: "signed_in",
            },
          ],
        ] as const) {
          const { text, values } = insertStatement(table, { ...decided.base, ...row });
          await c.query(text, values);
        }
      });
      expect(await ownCases(lee())).toContain(decided.caseId);
      expect(await count(decided.caseId)).toBe(1);
    });

    /** A run of a Check set to `setting` on `caseId` in B's first Project, by B's Admin. */
    const runOn = async (caseId: string, setting: "advise" | "decide") => {
      const row = rowOf.checkRun(fx.B, fx.B.projects[0], {
        case_id: caseId,
        setting_authored: setting,
        setting_in_force: setting,
      });
      expect(await adminB().insert("check_runs", row)).toBeNull();
      return row.id as string;
    };
    const checker = () => actingAs(client, { actorId: fx.B.checkActorId, organizationId: fx.B.id });

    it("makes the Check Actor a participant of a case a decide run joins, and of no other", async () => {
      const decided = await startedByAdmin();
      const advised = await startedByAdmin();
      await runOn(decided.caseId, "decide");
      await runOn(advised.caseId, "advise");
      const cases = (await checker().rows<{ id: string }>("SELECT id FROM cases")).map((r) => r.id);
      expect(cases).toContain(decided.caseId);
      expect(cases).not.toContain(advised.caseId);
      // Its grant reaches B's Project whose version sets a Check to decide, and grants only what it names.
      const projects = await checker().one<{
        visible: string[];
        complete: string[];
        write: string[];
      }>(
        `SELECT visible_project_ids() AS visible, permitted_project_ids('project.assignments.complete') AS complete,
                permitted_project_ids('project.write') AS write`,
      );
      const deciding = [fx.B.projects[0].id];
      expect(projects?.visible).toEqual(deciding);
      expect(projects?.complete).toEqual(deciding);
      expect(projects?.write).toEqual([]);
    });

    it("refuses an actor grant to any actor but the check actor", async () => {
      const grant = (actorId: string) =>
        adminB().insert("actor_grants", {
          id: uuidv7(),
          organization_id: fx.B.id,
          actor_id: actorId,
          permission: "project.read",
          project_id: fx.B.projects[0].id,
          created_by_actor_id: fx.B.adminActorId,
        });
      expect(await grant(fx.B.adminActorId)).not.toBeNull();
      expect(await grant(fx.B.checkActorId)).toBeNull();
    });

    it("backfills the Check Actor, its grant, and its participants once", async () => {
      const decided = await startedByAdmin();
      const runId = await runOn(decided.caseId, "decide");
      const lifted = ["actors", "actor_grants", "case_participants"];
      const state = async () => {
        const actors = await client.query<{ id: string; display_name: string }>(
          "SELECT id, display_name FROM actors WHERE organization_id = $1 AND kind = 'check'",
          [fx.B.id],
        );
        const actorIds = actors.rows.map((r) => r.id);
        const grants = await client.query<{ permission: string; project_id: string | null }>(
          "SELECT permission, project_id FROM actor_grants WHERE actor_id = ANY($1::uuid[])",
          [actorIds],
        );
        const participants = await client.query<{ id: string }>(
          "SELECT id FROM case_participants WHERE actor_id = ANY($1::uuid[]) AND case_id = $2",
          [actorIds, decided.caseId],
        );
        return {
          names: actors.rows.map((r) => r.display_name),
          grants: grants.rows,
          participants: participants.rows.map((r) => r.id),
        };
      };
      const backfill = async () => {
        for (const statement of checkActorBackfill) await client.query(statement);
        for (const t of lifted)
          await client.query(`ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY`);
      };
      await client.query("BEGIN");
      try {
        for (const t of lifted)
          await client.query(`ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY`);
        // As before migration 0035: B saved a decide Check and has no Check Actor.
        for (const table of lifted.toReversed())
          await client.query(
            `DELETE FROM "${table}" WHERE ${table === "actors" ? "id" : "actor_id"} = $1`,
            [fx.B.checkActorId],
          );
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await backfill();
        const after = {
          names: ["Automated check"],
          grants: [{ permission: "project.assignments.complete", project_id: fx.B.projects[0].id }],
          participants: [runId],
        };
        expect(await state()).toEqual(after);
        await backfill();
        expect(await state()).toEqual(after);
      } finally {
        await client.query("ROLLBACK");
      }
    });

    it("records no one for a pool Assignment", async () => {
      const pooled = await startedByAdmin();
      expect(
        await adminB().insert("assignments", {
          ...pooled.base,
          id: uuidv7(),
          case_id: pooled.caseId,
          case_requirement_id: pooled.requirementId,
          assignee_role: "Requester",
        }),
      ).toBeNull();
      expect(await count(pooled.caseId)).toBe(0);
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
    const set = adminB().updater("document_versions", fx.B.projects[0].documentVersionId);
    expect(await set("status = 'failed'")).toBe("23514");
    expect(await set("failure_reason = 'x'")).toBe("23514");
    expect(await set("status = 'failed', failure_reason = 'Unreadable file.'")).toBeNull();
    expect(await set("status = 'processed', failure_reason = NULL")).toBe("23514");
  });
});
