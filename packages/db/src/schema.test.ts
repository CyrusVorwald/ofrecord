import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { migrate } from "./migrate.ts";
import * as schema from "./schema/index.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs } from "./testing/session.ts";

const definitions = new Map(
  Object.values(schema as Record<string, unknown>)
    .filter((v): v is PgTable => is(v, PgTable))
    .map((t) => [getTableConfig(t).name, getTableConfig(t)] as const),
);

/**
 * Deferrable keys drizzle-orm cannot express, added by hand in 0001_rls_and_grants.sql
 * (src/schema/tenancy.ts, above `organizations`).
 */
const handWrittenConstraints: Partial<Record<TableName, string[]>> = {
  organizations: ["organizations_created_by_actor_id_fk:f", "organizations_system_actor_id_fk:f"],
  actors: ["actors_created_by_actor_id_fk:f"],
  case_history: [
    "case_history_case_requirement_id_fk:f",
    "case_history_decision_id_fk:f",
    "case_history_attribute_value_id_fk:f",
  ],
};

/** The constraints (`name:kind`, kind as in `pg_constraint.contype`) and indexes a table's definition declares. */
function declared(table: TableName) {
  const config = definitions.get(table);
  if (!config) throw new Error(`${table} has no Drizzle definition`);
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
  const adminA = () => actingAs(client, { actorId: fx.A.adminActorId, organizationId: fx.A.id });
  const adminB = () => actingAs(client, { actorId: fx.B.adminActorId, organizationId: fx.B.id });
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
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
        "SELECT conname || ':' || contype::text AS entry FROM pg_constraint WHERE conrelid = ('public.' || $1)::regclass AND contype IN ('p', 'f', 'c', 'u', 'x')",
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

  it.each(tableNames)("%s has read and insert policies", async (table) => {
    const policies = await client.query<{ cmd: string }>(
      "SELECT cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = $1",
      [table],
    );
    expect(policies.rows.map((p) => p.cmd)).toEqual(expect.arrayContaining(["INSERT", "SELECT"]));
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
      adminA().state(
        "INSERT INTO renditions (id, organization_id, project_id, document_version_id, kind, content, created_by_actor_id) VALUES ($1, $2, $3, $4, 'text', 'x', $5)",
        [uuidv7(), fx.A.id, projectId, versionId, fx.A.adminActorId],
      );
    expect(await insert(null, p.documentVersionId)).toBe("23514");
    expect(await insert(p.id, p.documentVersionId)).toBe("23505");
  });

  it("has an owner-scope trigger on every Project-scoped table that names a Case, Assignment, Record, or Document", async () => {
    const owners = ["case_id", "assignment_id", "record_id", "document_id", "document_version_id"];
    const scoped = await client.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name = 'project_id'
          AND EXISTS (
            SELECT 1 FROM information_schema.columns o
             WHERE o.table_schema = 'public' AND o.table_name = c.table_name AND o.column_name = ANY($1)
          )
        ORDER BY c.table_name`,
      [owners],
    );
    const triggered = await client.query<{ tgname: string }>(
      `SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
          AND t.tgfoid = 'public.enforce_owner_scope'::regproc`,
    );
    const have = new Set(triggered.rows.map((r) => r.tgname));
    const tables = scoped.rows.map((r) => r.table_name);
    expect(tables).toEqual(expect.arrayContaining(["assignments", "magic_links", "notifications"]));
    expect(tables.filter((t) => !have.has(`${t}_owner_scope`))).toEqual([]);
  });

  it("refuses a notice or a link whose Project differs from its Assignment's", async () => {
    const [p, other] = fx.B.projects;
    const notice = (projectId: string) =>
      adminB().state(
        "INSERT INTO notifications (id, organization_id, project_id, case_id, assignment_id, actor_id, kind, key, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 'assigned', $7, $6)",
        [uuidv7(), fx.B.id, projectId, p.caseId, p.assignmentId, fx.B.adminActorId, uuidv7()],
      );
    const link = (projectId: string) =>
      adminB().state(
        "INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', $5)",
        [uuidv7(), fx.B.id, projectId, uuidv7(), fx.B.adminActorId, p.assignmentId],
      );
    expect(await notice(other.id)).toBe("23514");
    expect(await link(other.id)).toBe("23514");
    expect(await notice(p.id)).toBeNull();
    expect(await link(p.id)).toBeNull();
  });

  it("refuses an Audit package or an upload whose Project differs from its Case's or Document's", async () => {
    const [p, other] = fx.B.projects;
    const pkg = (projectId: string) =>
      adminB().state(
        "INSERT INTO audit_packages (id, organization_id, project_id, case_id, as_of, formats, generated_by_actor_id, created_by_actor_id) VALUES ($1, $2, $3, $4, now(), '{json}', $5, $5)",
        [uuidv7(), fx.B.id, projectId, p.caseId, fx.B.adminActorId],
      );
    const upload = (projectId: string | null, documentId: string | null) => {
      const id = uuidv7();
      return adminB().state(
        "INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, 'text/plain', 1, now() + interval '1 hour', $6)",
        [id, fx.B.id, projectId, documentId, `uploads/${id}`, fx.B.adminActorId],
      );
    };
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
    try {
      await adminB().query(
        "INSERT INTO comments (id, organization_id, project_id, case_id, body, author_actor_id, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 'x', $5, 'web', $5)",
        [uuidv7(), fx.B.id, b.id, a.caseId, fx.B.adminActorId],
      );
      expect.unreachable("insert should fail");
    } catch (error) {
      expect((error as Error).message).toBe("The case this row belongs to cannot be found.");
    }
  });

  it("numbers history without gaps and keeps the Case's version current", async () => {
    const [p] = fx.A.projects;
    const append = (sequence: number) =>
      adminA().state(
        "INSERT INTO case_history (id, organization_id, project_id, case_id, process_version_id, sequence, command, actor_id, authority, channel, requirement_statuses_before, requirement_statuses_after, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 'reevaluate', $7, 'system', 'system', '{}', '{}', $7)",
        [uuidv7(), fx.A.id, p.id, p.caseId, p.processVersionId, sequence, fx.A.adminActorId],
      );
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
  });

  it("allows one system Actor per Organization", async () => {
    expect(
      await adminA().state(
        "INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id) VALUES ($1, $2, 'system', 'Second', $3)",
        [uuidv7(), fx.A.id, fx.A.adminActorId],
      ),
    ).toBe("23505");
  });

  it("applies the migrations again without change", async () => {
    await expect(migrate(databaseUrl() as string)).resolves.toBeUndefined();
  });
});
