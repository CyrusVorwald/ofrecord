import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { migrate } from "./migrate.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { rows, sqlState, withRole } from "./testing/session.ts";

describe.skipIf(!databaseUrl())("schema structure", () => {
  let client: Client;
  let fx: Fixture;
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

  it.each(tableNames)(
    "%s carries the conventional columns, forced RLS, and policies",
    async (table) => {
      const cols = await client.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
        [table],
      );
      const names = cols.rows.map((c) => c.column_name);
      expect(names).toContain("id");
      expect(names).toContain("created_at");
      expect(names).toContain("created_by_actor_id");
      if (table !== "organizations") expect(names).toContain("organization_id");

      const rls = await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ('public.' || $1)::regclass",
        [table],
      );
      expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

      const policies = await client.query<{ cmd: string }>(
        "SELECT cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = $1",
        [table],
      );
      expect(policies.rows.map((p) => p.cmd).sort()).toEqual(
        expect.arrayContaining(["INSERT", "SELECT"]),
      );
    },
  );

  it("denies ofrecord_app the right to create objects in the schema", async () => {
    const r = await client.query<{ ok: boolean }>(
      "SELECT has_schema_privilege('ofrecord_app', 'public', 'CREATE') AS ok",
    );
    expect(r.rows[0]?.ok).toBe(false);
  });

  it("refuses a row whose scope differs from its owner's", async () => {
    const p = fx.A.projects[0] as Fixture["A"]["projects"][number];
    const s = { actorId: fx.A.adminActorId, organizationId: fx.A.id };
    const insert = (projectId: string | null, versionId: string) =>
      sqlState(
        client,
        "ofrecord_app",
        s,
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
    const [p, other] = fx.B.projects as [
      Fixture["B"]["projects"][number],
      Fixture["B"]["projects"][number],
    ];
    const s = { actorId: fx.B.adminActorId, organizationId: fx.B.id };
    const notice = (projectId: string) =>
      sqlState(
        client,
        "ofrecord_app",
        s,
        "INSERT INTO notifications (id, organization_id, project_id, case_id, assignment_id, actor_id, kind, key, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 'assigned', $7, $6)",
        [uuidv7(), fx.B.id, projectId, p.caseId, p.assignmentId, fx.B.adminActorId, uuidv7()],
      );
    const link = (projectId: string) =>
      sqlState(
        client,
        "ofrecord_app",
        s,
        "INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', $5)",
        [uuidv7(), fx.B.id, projectId, uuidv7(), fx.B.adminActorId, p.assignmentId],
      );
    expect(await notice(other.id)).toBe("23514");
    expect(await link(other.id)).toBe("23514");
    expect(await notice(p.id)).toBeNull();
    expect(await link(p.id)).toBeNull();
  });

  it("treats an owner the session cannot see as not found", async () => {
    const a = fx.A.projects[0] as Fixture["A"]["projects"][number];
    const b = fx.B.projects[0] as Fixture["B"]["projects"][number];
    try {
      await withRole(
        client,
        "ofrecord_app",
        { actorId: fx.B.adminActorId, organizationId: fx.B.id },
        (c) =>
          c.query(
            "INSERT INTO comments (id, organization_id, project_id, case_id, body, author_actor_id, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 'x', $5, 'web', $5)",
            [uuidv7(), fx.B.id, b.id, a.caseId, fx.B.adminActorId],
          ),
      );
      expect.unreachable("insert should fail");
    } catch (error) {
      expect((error as Error).message).toBe("The case this row belongs to cannot be found.");
    }
  });

  it("numbers history without gaps and keeps the Case's version current", async () => {
    const p = fx.A.projects[0] as Fixture["A"]["projects"][number];
    const s = { actorId: fx.A.adminActorId, organizationId: fx.A.id };
    const append = (sequence: number) =>
      sqlState(
        client,
        "ofrecord_app",
        s,
        "INSERT INTO case_history (id, organization_id, project_id, case_id, process_version_id, sequence, command, actor_id, authority, channel, requirement_statuses_before, requirement_statuses_after, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 'reevaluate', $7, 'system', 'system', '{}', '{}', $7)",
        [uuidv7(), fx.A.id, p.id, p.caseId, p.processVersionId, sequence, fx.A.adminActorId],
      );
    const version = async () =>
      (
        await rows<{ version: string }>(
          client,
          "ofrecord_app",
          s,
          "SELECT version FROM cases WHERE id = $1",
          [p.caseId],
        )
      )[0]?.version;
    expect(await version()).toBe("2");
    expect(await append(4)).toBe("23514");
    expect(await append(2)).toBe("23514");
    expect(await append(3)).toBeNull();
    expect(await version()).toBe("3");
  });

  it("allows one system Actor per Organization", async () => {
    expect(
      await sqlState(
        client,
        "ofrecord_app",
        { actorId: fx.A.adminActorId, organizationId: fx.A.id },
        "INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id) VALUES ($1, $2, 'system', 'Second', $3)",
        [uuidv7(), fx.A.id, fx.A.adminActorId],
      ),
    ).toBe("23505");
  });

  it("applies the migrations again without change", async () => {
    await expect(migrate(databaseUrl() as string)).resolves.toBeUndefined();
  });
});
