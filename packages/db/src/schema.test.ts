import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { migrate } from "./migrate.ts";
import { tableConfig } from "./policies.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { rowOf } from "./testing/rows.ts";
import { actingAs, insertStatement } from "./testing/session.ts";

/**
 * Deferrable keys drizzle-orm cannot express, added by hand in 0001_rls_and_grants.sql
 * (src/schema/tenancy.ts, above `organizations`).
 */
const handWrittenConstraints: Partial<Record<TableName, string[]>> = {
  organizations: [
    "organizations_created_by_actor_id_fk:f:deferred",
    "organizations_system_actor_id_fk:f:deferred",
  ],
  actors: ["actors_created_by_actor_id_fk:f:deferred"],
  case_history: [
    "case_history_case_requirement_id_fk:f:deferred",
    "case_history_attribute_value_id_fk:f:deferred",
  ],
};

/**
 * The constraints (`name:kind[:deferred]`, kind as in `pg_constraint.contype`, `deferred` when
 * initially deferred) and indexes a table's definition declares.
 */
function declared(table: TableName) {
  const config = tableConfig(table);
  const primary = config.columns.some((c) => c.primary) ? [`${table}_pkey`] : [];
  const composite = config.primaryKeys.map((k) => k.getName());
  const uniques = [
    ...config.uniqueConstraints.map((u) => u.getName()),
    ...config.columns.filter((c) => c.isUnique).map((c) => c.uniqueName as string),
  ];
  return {
    constraints: [
      ...[...primary, ...composite].map((n) => `${n}:p`),
      ...config.foreignKeys.map((f) => `${f.getName()}:f`),
      ...config.checks.map((c) => `${c.name}:c`),
      ...uniques.map((n) => `${n}:u`),
      ...(handWrittenConstraints[table] ?? []),
    ].sort(),
    indexes: [
      ...primary,
      ...composite,
      ...uniques,
      ...config.indexes.map((i) => i.config.name as string),
    ].sort(),
  };
}

describe.skipIf(!databaseUrl())("schema structure", () => {
  let client: Client;
  let fx: Fixture;
  const adminA = () => actingAs(client, fx.A.admin);
  const adminB = () => actingAs(client, fx.B.admin);
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  it("migrated as a role that is neither superuser nor exempt from row-level security", async () => {
    const r = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it.each(tableNames)("%s carries the conventional columns", async (table) => {
    const cols = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    );
    const names = cols.rows.map((c) => c.column_name);
    expect(names).toContain("id");
    expect(names).toContain("created_at");
    expect(names).toContain("created_by_actor_id");
    if (table !== "organizations") expect(names).toContain("organization_id");
  });

  it.each(tableNames)(
    "%s has the constraints and indexes its definition declares",
    async (table) => {
      const constraints = await client.query<{ entry: string }>(
        "SELECT conname || ':' || contype::text || CASE WHEN condeferred THEN ':deferred' ELSE '' END AS entry FROM pg_constraint WHERE conrelid = ('public.' || $1)::regclass AND contype IN ('p', 'f', 'c', 'u', 'x')",
        [table],
      );
      const indexes = await client.query<{ indexname: string }>(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1",
        [table],
      );
      const expected = declared(table);
      expect(constraints.rows.map((r) => r.entry).sort()).toEqual(expected.constraints);
      expect(indexes.rows.map((r) => r.indexname).sort()).toEqual(expected.indexes);
    },
  );

  it.each(tableNames)("%s forces row-level security", async (table) => {
    const rls = await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ('public.' || $1)::regclass",
      [table],
    );
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it("denies ofrecord_app the right to create objects in the schema", async () => {
    const r = await client.query<{ ok: boolean }>(
      "SELECT has_schema_privilege('ofrecord_app', 'public', 'CREATE') AS ok",
    );
    expect(r.rows[0]?.ok).toBe(false);
  });

  it("refuses a row whose scope differs from its owner's", async () => {
    const [p] = fx.A.projects;
    const insert = (projectId: string | null, versionId: string) =>
      adminA().insert("renditions", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: projectId,
        document_version_id: versionId,
        kind: "text",
        content: "x",
        created_by_actor_id: fx.A.adminActorId,
      });
    expect(await insert(null, p.documentVersionId)).toBe("23514");
    expect(await insert(p.id, p.documentVersionId)).toBe("23505");
  });

  it("refuses a notice or a link whose Project differs from its Assignment's, and a notice not by the System", async () => {
    const [p, other] = fx.B.projects;
    const notice = (projectId: string) =>
      actingAs(client, fx.B.system).insert(
        "notifications",
        rowOf.notification(fx.B, p, { project_id: projectId }),
      );
    const link = (projectId: string) =>
      adminB().insert("magic_links", rowOf.magicLink(fx.B, p, { project_id: projectId }));
    expect(await notice(other.id)).toBe("23514");
    expect(await link(other.id)).toBe("23514");
    expect(await notice(p.id)).toBeNull();
    expect(await link(p.id)).toBeNull();
    expect(await adminB().insert("notifications", rowOf.notification(fx.B, p))).toBe("42501");
  });

  it("refuses an Audit package or an upload whose Project differs from its Case's or Document's", async () => {
    const [p, other] = fx.B.projects;
    const pkg = (projectId: string) =>
      adminB().insert("audit_packages", rowOf.auditPackage(fx.B, p, { project_id: projectId }));
    const upload = (projectId: string | null, documentId: string | null) =>
      adminB().insert(
        "pending_uploads",
        rowOf.pendingUpload(fx.B, p, { project_id: projectId, document_id: documentId }),
      );
    expect(await pkg(other.id)).toBe("23514");
    expect(await pkg(p.id)).toBeNull();
    expect(await upload(other.id, p.documentId)).toBe("23514");
    expect(await upload(null, p.documentId)).toBe("23514");
    expect(await upload(p.id, p.documentId)).toBeNull();
    // An emailed upload names no Document yet, so it has no owner to match.
    expect(await upload(other.id, null)).toBeNull();
  });

  it("treats an owner the session cannot see as not found", async () => {
    const [a] = fx.A.projects;
    const [b] = fx.B.projects;
    const { text, values } = insertStatement(
      "comments",
      rowOf.comment(fx.B, b, { case_id: a.caseId }),
    );
    expect(await adminB().error(text, values)).toBe(
      "The case this row belongs to cannot be found.",
    );
  });

  it("keeps a page's Meeting one of its own Organization's", async () => {
    const [p] = fx.A.projects;
    const page = (meetingId: string | null) =>
      adminA().insert("pages", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: p.id,
        case_id: p.caseId,
        kind: "minutes",
        title: "Minutes",
        meeting_id: meetingId,
        created_by_actor_id: fx.A.adminActorId,
      });
    const elsewhere = fx.rows.find((r) => r.table === "meetings" && r.organizationId === fx.B.id);
    expect(elsewhere).toBeDefined();
    expect(await page(uuidv7())).toBe("23503");
    expect(await page(elsewhere?.id as string)).toBe("23503");
    expect(await page(null)).toBeNull();
  });

  it("numbers history without gaps, keeps the Case's version current, and holds its run record", async () => {
    const [p] = fx.A.projects;
    const append = (sequence: number, extra: Record<string, unknown> = {}) =>
      adminA().insert("case_history", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: p.id,
        case_id: p.caseId,
        process_version_id: p.processVersionId,
        sequence,
        command: "reevaluate",
        actor_id: fx.A.adminActorId,
        subject_actor_id: fx.A.adminActorId,
        authority: "system",
        channel: "system",
        requirement_statuses_before: {},
        requirement_statuses_after: {},
        created_by_actor_id: fx.A.adminActorId,
        ...extra,
      });
    const version = async () =>
      (
        await adminA().one<{ version: string }>("SELECT version FROM cases WHERE id = $1", [
          p.caseId,
        ])
      ).version;
    expect(await version()).toBe("2");
    expect(await append(4)).toBe("23514");
    expect(await append(2)).toBe("23514");
    expect(await append(3)).toBeNull();
    expect(await version()).toBe("3");
    // Overrides are a list, and the Actor whose session ran the command is one of the Organization's.
    expect(await append(4, { check_overrides: { reason_kind: "other" } })).toBe("23514");
    expect(await append(4, { subject_actor_id: uuidv7() })).toBe("23503");
  });

  it("stores a check run that could not run for one of its reasons, refused among them", async () => {
    const run = (reason: string) =>
      adminA().insert(
        "check_runs",
        rowOf.checkRun(fx.A, fx.A.projects[0], { unavailable_reason: reason }),
      );
    expect(await run("refused")).toBeNull();
    expect(await run("declined")).toBe("23514");
  });

  it("allows one system Actor per Organization", async () => {
    expect(
      await adminA().insert("actors", {
        id: uuidv7(),
        organization_id: fx.A.id,
        kind: "system",
        display_name: "Second",
        created_by_actor_id: fx.A.adminActorId,
      }),
    ).toBe("23505");
  });

  it("keeps one Member per identity and one grant in force per Member, Role, and Project", async () => {
    const idp = await adminA().one<{ idp_issuer: string; idp_subject: string }>(
      "SELECT idp_issuer, idp_subject FROM members WHERE id = $1",
      [fx.A.adminMemberId],
    );
    const actorId = uuidv7();
    const base = { organization_id: fx.A.id, created_by_actor_id: fx.A.adminActorId };
    expect(
      await adminA().insert("actors", {
        id: actorId,
        kind: "member",
        display_name: "Twin",
        ...base,
      }),
    ).toBeNull();
    expect(
      await adminA().insert("members", {
        id: uuidv7(),
        actor_id: actorId,
        email: "t@x",
        ...idp,
        ...base,
      }),
    ).toBe("23505");
    // The Admin's seeded grant is Organization-wide, so a second one differs only by a null Project.
    expect(
      await adminA().insert("role_grants", {
        id: uuidv7(),
        member_id: fx.A.adminMemberId,
        role_id: fx.A.adminRoleId,
        project_id: null,
        ...base,
      }),
    ).toBe("23505");
  });

  it.each([
    ["policies", {}],
    ["objects", { plural_name: "Twins" }],
    ["forms", {}],
  ] as const)("keeps an Organization-level %s slug unique", async (table, extra) => {
    const row = () => ({
      id: uuidv7(),
      organization_id: fx.A.id,
      project_id: null,
      name: "Twin",
      slug: `twin-${table}`,
      created_by_actor_id: fx.A.adminActorId,
      ...extra,
    });
    expect(await adminA().insert(table, row())).toBeNull();
    expect(await adminA().insert(table, row())).toBe("23505");
  });

  it("scopes a history idempotency key to its Actor", async () => {
    const p = fx.B.projects[1];
    const { version } = await adminB().one<{ version: string }>(
      "SELECT version FROM cases WHERE id = $1",
      [p.caseId],
    );
    let sequence = Number(version);
    const append = (actorId: string) =>
      adminB().insert("case_history", {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: p.id,
        case_id: p.caseId,
        process_version_id: p.processVersionId,
        sequence: ++sequence,
        command: "reevaluate",
        actor_id: actorId,
        subject_actor_id: actorId,
        authority: "system",
        channel: "system",
        idempotency_key: "same-key",
        requirement_statuses_before: {},
        requirement_statuses_after: {},
        created_by_actor_id: fx.B.adminActorId,
      });
    expect(await append(fx.B.adminActorId)).toBeNull();
    expect(await append(fx.B.systemActorId)).toBeNull();
    expect(await append(fx.B.adminActorId)).toBe("23505");
  });

  it("applies the migrations again without change", async () => {
    await expect(migrate(databaseUrl() as string)).resolves.toBeUndefined();
  });
});
