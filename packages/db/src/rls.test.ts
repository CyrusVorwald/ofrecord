import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindSession } from "./bind.ts";
import { type TableName, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { grantShape, tableConfig } from "./policies.ts";
import { renderSecurity } from "./render.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { expectedVisible, type OracleSession } from "./testing/oracle.ts";
import { inHours, rowOf, sha256Hex } from "./testing/rows.ts";
import {
  actingAs,
  applySession,
  insertStatement,
  type Queryable,
  type Row,
  type Session,
} from "./testing/session.ts";

describe.skipIf(!databaseUrl())("row-level security", () => {
  let client: Client;
  let fx: Fixture;
  /** A Member of B granted read and `project.cases.read_all` in B's first Project only. */
  let reader: { actorId: string; organizationId: string };
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
    reader = await memberWith(["project.read", "project.cases.read_all"]);
  });
  afterAll(async () => {
    await client?.end();
  });

  const as = (session: Session) => actingAs(client, session);
  /** A write `ofrecord_app` may not make, by the owner role past row-level security, as a migration writes. */
  async function ownerWrite(table: TableName, text: string, values: unknown[]) {
    await client.query("BEGIN");
    try {
      await client.query(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`);
      await client.query(text, values);
      await client.query(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  const mismatched = () => ({ actorId: fx.A.adminActorId, organizationId: fx.B.id });
  const signIn = () => ({
    organizationId: fx.A.id,
    idpIssuer: "https://idp.example",
    idpSubject: `ada-${fx.A.slug}`,
  });
  const tokenOnly = () => ({ sessionTokenHash: fx.A.sessionTokenHash });

  const fixtureIds = (table: TableName) =>
    new Set(fx.rows.filter((r) => r.table === table).map((r) => r.id));
  const all = (table: TableName) => [...fixtureIds(table)].sort();

  async function visibleIds(table: TableName, session: Session) {
    const ids = fixtureIds(table);
    return (await as(session).ids(table)).filter((id) => ids.has(id)).sort();
  }

  const expectedIds = (table: TableName, s: OracleSession) =>
    expectedVisible(fx.rows, table, s)
      .map((r) => r.id)
      .sort();

  const ofB = (table: TableName, seen: string[]) =>
    fx.rows
      .filter((r) => r.table === table && r.organizationId === fx.B.id)
      .some((r) => seen.includes(r.id));

  /** A session of `org` whose grants reach every Project and read every Case there. */
  const everything = (
    org: { projects: { id: string }[] },
    session: { actorId: string; organizationId: string },
  ): OracleSession => {
    const projects = org.projects.map((p) => p.id);
    return { ...session, visibleProjectIds: projects, readAllProjectIds: projects };
  };

  describe.each(tableNames)("%s", (table) => {
    it("shows A's Admin every A row and nothing of B", async () => {
      const s = everything(fx.A, fx.A.admin);
      const seen = await visibleIds(table, s);
      expect(seen).toEqual(expectedIds(table, s));
      // Earlier words a hold kept are read by the owner's records functions alone (slice F).
      if (table !== "held_copies") expect(seen.length, `A rows of ${table}`).toBeGreaterThan(0);
      expect(ofB(table, seen)).toBe(false);
    });

    it("shows B's requester, who lacks read_all, only what belongs to the cases they started, were asked on, or decided on", async () => {
      const s = {
        ...fx.B.limited.session,
        visibleProjectIds: [fx.B.limited.projectId],
        readAllProjectIds: [],
      };
      expect(await visibleIds(table, s)).toEqual(expectedIds(table, s));
    });

    it("shows B's second requester only what belongs to their own case", async () => {
      const s = {
        ...fx.B.limited.other.session,
        visibleProjectIds: [fx.B.limited.projectId],
        readAllProjectIds: [],
      };
      expect(await visibleIds(table, s)).toEqual(expectedIds(table, s));
    });

    it("shows a holder of read_all in one Project every case of that Project only", async () => {
      const [mine] = fx.B.projects;
      const s = { ...reader, visibleProjectIds: [mine.id], readAllProjectIds: [mine.id] };
      expect(await visibleIds(table, s)).toEqual(expectedIds(table, s));
    });

    it("shows B's Admin, who holds read_all everywhere, every case of B", async () => {
      const s = everything(fx.B, fx.B.admin);
      expect(await visibleIds(table, s)).toEqual(expectedIds(table, s));
    });

    it("shows the system Actor every row of its Organization and nothing of another", async () => {
      const s = everything(fx.A, { actorId: fx.A.systemActorId, organizationId: fx.A.id });
      const seen = await visibleIds(table, s);
      expect(seen).toEqual(expectedIds(table, s));
      expect(ofB(table, seen)).toBe(false);
    });
    it("shows nothing when the settings were reset on a reused connection", async () => {
      expect(await visibleIds(table, {})).toEqual([]);
    });

    it("shows nothing on a connection that never set the settings", async () => {
      const fresh = new Client({ connectionString: databaseUrl() });
      await fresh.connect();
      try {
        await fresh.query("SET ROLE ofrecord_app");
        const r = await fresh.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}"`);
        expect(Number(r.rows[0]?.n)).toBe(0);
      } finally {
        await fresh.end();
      }
    });

    // The two raw-keyed tables expose identity to a mismatched pair; see the named test below.
    if (table !== "organizations" && table !== "actors") {
      it("shows a mismatched Actor and Organization pair nothing", async () => {
        expect(await visibleIds(table, mismatched())).toEqual([]);
      });
    }

    if (table !== "members" && table !== "organizations" && table !== "actors") {
      it("shows a sign-in with identity provider claims nothing", async () => {
        expect(await visibleIds(table, signIn())).toEqual([]);
      });
    }

    if (table !== "sessions") {
      it("shows a request with only a session token hash nothing", async () => {
        expect(await visibleIds(table, tokenOnly())).toEqual([]);
      });
    }
  });

  /**
   * Row-level security confines the rows `ofrecord_app` may update and the column grants what may
   * change in them: a column the service never writes is refused even on a row the session may
   * update, so identity, tenancy, authorship, and parent keys stay as inserted.
   */
  describe.each(tableNames.filter((t) => !grantShape(t).appendOnly))("updating %s", (table) => {
    const { updateColumns } = grantShape(table);
    const withheld = tableConfig(table)
      .columns.map((c) => c.name)
      .filter((c) => !updateColumns.includes(c));
    // Of actors, only an External Participant's row is updated (2).
    const rowId = () => {
      const row = fx.rows.find(
        (r) =>
          r.table === table &&
          r.organizationId === fx.A.id &&
          (table !== "actors" || r.values.kind === "external_participant"),
      );
      if (!row) throw new Error(`no fixture row for ${table}`);
      return row.id;
    };

    it("withholds identity, tenancy, and authorship", () => {
      for (const c of ["id", "organization_id", "project_id", "created_by_actor_id"]) {
        expect(updateColumns).not.toContain(c);
      }
    });

    // A generated column is refused to every role, by its own error.
    const generated = tableConfig(table).columns.flatMap((c) => (c.generated ? [c.name] : []));
    it.each(withheld)("refuses %s to A's Admin", async (column) => {
      expect(await as(fx.A.admin).updater(table, rowId())(`${column} = ${column}`)).toBe(
        generated.includes(column) ? "428C9" : "42501",
      );
    });

    it("lets A's Admin update a column the service writes", async () => {
      const [column] = updateColumns;
      // Rolled back. A no-op write that the table's own rule refuses has reached the row all the same.
      const outcome = await as(fx.A.admin).tx(
        async (c) => {
          try {
            return (
              await c.query(`UPDATE "${table}" SET ${column} = ${column} WHERE id = $1`, [rowId()])
            ).rowCount;
          } catch (error) {
            return (error as { code?: string }).code;
          }
        },
        { commit: false },
      );
      expect([1, "23514"]).toContain(outcome);
    });
  });

  /**
   * An External Participant never holds a session of their own: the System's acts for them
   * (docs/tenancy-and-authorization.md, Actors). A session bound to their Actor binds no home, since
   * `session_organization_id()` is null for them, so it reads the Organization row and the Actors'
   * names and nothing else, and writes nothing.
   */
  describe("a session bound to an External Participant's own Actor (2)", () => {
    const participant = () => ({ actorId: fx.A.participantActorId, organizationId: fx.A.id });
    const actorsOfA = () =>
      fx.rows
        .filter((r) => r.table === "actors" && r.organizationId === fx.A.id)
        .map((r) => r.id)
        .sort();

    it.each(tableNames)(
      "reads nothing of %s but the Organization row and Actors' names",
      async (table) => {
        const seen = (await as(participant()).ids(table)).sort();
        const expected =
          table === "organizations" ? [fx.A.id] : table === "actors" ? actorsOfA() : [];
        if (table === "actors") expect(seen).toEqual(expect.arrayContaining(expected));
        else expect(seen).toEqual(expected);
        if (table === "actors") {
          const kinds = await as(participant()).rows<{ organization_id: string }>(
            "SELECT DISTINCT organization_id FROM actors",
          );
          expect(kinds).toEqual([{ organization_id: fx.A.id }]);
        }
      },
    );

    it("binds no home Organization, while its Admin's session binds one", async () => {
      const home = (session: { actorId: string; organizationId: string }) =>
        as(session).one<{ id: string | null }>("SELECT session_organization_id() AS id");
      expect(await home(participant())).toEqual({ id: null });
      expect(await home(fx.A.admin)).toEqual({ id: fx.A.id });
    });

    it("writes nothing, its own audit event or Actor included", async () => {
      const s = as(participant());
      expect(
        await s.insert("audit_events", {
          id: uuidv7(),
          organization_id: fx.A.id,
          kind: "magic_link.rejected",
          actor_id: fx.A.participantActorId,
          channel: "email",
          subject_kind: "magic_link",
          subject_id: uuidv7(),
          detail: {},
          created_by_actor_id: fx.A.participantActorId,
          occurred_at: new Date(),
        }),
      ).toBe("42501");
      expect(await s.updater("actors", fx.A.participantActorId)("disabled_at = now()")).toBeNull();
      expect(
        await as(fx.A.admin).one<{ disabled_at: Date | null }>(
          "SELECT disabled_at FROM actors WHERE id = $1",
          [fx.A.participantActorId],
        ),
      ).toEqual({ disabled_at: null });
    });
  });

  it("lets an Admin disable an External Participant and bring them back, and no other Actor", async () => {
    const admin = as(fx.A.admin);
    const disabledAt = (id: string) =>
      admin.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM actors WHERE id = $1", [id]);
    await admin.query("UPDATE actors SET disabled_at = now() WHERE id = $1", [
      fx.A.participantActorId,
    ]);
    expect((await disabledAt(fx.A.participantActorId)).disabled_at).not.toBeNull();
    await admin.query("UPDATE actors SET disabled_at = NULL WHERE id = $1", [
      fx.A.participantActorId,
    ]);
    expect(await disabledAt(fx.A.participantActorId)).toEqual({ disabled_at: null });
    // A member's own actor is theirs to rename, never to disable; another's is not reached.
    expect(await admin.updater("actors", fx.A.adminActorId)("disabled_at = now()")).toBe("42501");
    const other = await as(fx.B.limited.session).query(
      "UPDATE actors SET disabled_at = now() WHERE id = $1",
      [fx.B.admin.actorId],
    );
    expect(other.rowCount).toBe(0);
    expect(await admin.updater("actors", fx.A.participantActorId)("display_name = 'x'")).toBe(
      "42501",
    );
    // An App's Actor, the trigger's other branch (review S10): disabled and brought back by an
    // administrator, never renamed by the app role.
    const app = uuidv7();
    expect(
      await admin.insert("actors", {
        id: app,
        organization_id: fx.A.id,
        kind: "app",
        display_name: "Expense sync",
        created_by_actor_id: fx.A.adminActorId,
      }),
    ).toBeNull();
    expect(await admin.updater("actors", app)("disabled_at = now()")).toBeNull();
    expect(await admin.updater("actors", app)("display_name = 'Renamed'")).toBe("42501");
    expect(
      await as(fx.B.admin).query("UPDATE actors SET disabled_at = now() WHERE id = $1", [
        fx.A.participantActorId,
      ]),
    ).toMatchObject({ rowCount: 0 });
  });

  it("invites an External Participant only as such an Actor, for a Record of the Party Object", async () => {
    const admin = as(fx.A.admin);
    const row = (actorId: string, recordId: string) => ({
      id: uuidv7(),
      organization_id: fx.A.id,
      actor_id: actorId,
      email: `${uuidv7()}@party.example`,
      party_record_id: recordId,
      created_by_actor_id: fx.A.adminActorId,
    });
    const [project] = fx.A.projects;
    expect(
      await admin.insert("external_participants", row(fx.A.adminActorId, fx.A.partyRecordId)),
    ).toBe("23514");
    const other = uuidv7();
    await admin.insert("actors", {
      id: other,
      organization_id: fx.A.id,
      kind: "external_participant",
      display_name: "Other",
      created_by_actor_id: fx.A.adminActorId,
    });
    expect(await admin.insert("external_participants", row(other, project.recordId))).toBe("23514");
    expect(
      await admin.insert("external_participants", {
        ...row(other, fx.A.partyRecordId),
        email: `PAT@party-${fx.A.slug}.example`,
      }),
    ).toBe("23505");
    // Another Organization's Admin finds neither, and is refused either way.
    expect(["42501", "23514"]).toContain(
      await as(fx.B.admin).insert("external_participants", row(other, fx.A.partyRecordId)),
    );
  });

  it("shows a mismatched pair only the Organization row, and lets it change nothing", async () => {
    const s = mismatched();
    expect(await visibleIds("organizations", s)).toEqual([fx.B.id]);
    // Its row is not the session's home, so the rename finds no row to change.
    expect(
      await as(s).state("UPDATE organizations SET name = 'x' WHERE id = $1", [fx.B.id]),
    ).toBeNull();
    expect(
      await as(fx.B.admin).rows<{ name: string }>("SELECT name FROM organizations WHERE id = $1", [
        fx.B.id,
      ]),
    ).toEqual([{ name: `Org ${fx.B.slug}` }]);
  });

  it("lets whoever manages the Organization rename it, and no other Member (wave 7, SA-8)", async () => {
    const rename = (who: Parameters<typeof as>[0], name: string) =>
      as(who).state("UPDATE organizations SET name = $2 WHERE id = $1", [fx.B.id, name]);
    const named = () =>
      as(fx.B.admin).rows<{ name: string }>("SELECT name FROM organizations WHERE id = $1", [
        fx.B.id,
      ]);
    // Refused loudly, in the new row's check, never by matching no row (owner, 2026-11-07).
    expect(await rename(fx.B.limited.session, "Taken")).toBe("42501");
    expect(await named()).toEqual([{ name: `Org ${fx.B.slug}` }]);
    expect(await rename(fx.B.admin, "Renamed")).toBeNull();
    expect(await named()).toEqual([{ name: "Renamed" }]);
    expect(await rename(fx.B.admin, `Org ${fx.B.slug}`)).toBeNull();
    expect(
      await as(fx.B.admin).state("UPDATE organizations SET slug = 'x' WHERE id = $1", [fx.B.id]),
    ).toBe("42501");
  });

  it("lets whoever manages the Organization switch export on a role, and nothing else (owner, 27 October)", async () => {
    const roleId = uuidv7();
    const reads = ["project.read", "project.export"];
    expect(
      await as(fx.B.admin).insert("roles", {
        id: roleId,
        organization_id: fx.B.id,
        name: `Exporter ${roleId}`,
        permissions: reads,
        created_by_actor_id: fx.B.adminActorId,
      }),
    ).toBeNull();
    const set = (who: Parameters<typeof as>[0], id: string, permissions: string[]) =>
      as(who).state("UPDATE roles SET permissions = $2 WHERE id = $1", [id, permissions]);
    const held = async () =>
      (
        await as(fx.B.admin).rows<{ permissions: string[] }>(
          "SELECT permissions FROM roles WHERE id = $1",
          [roleId],
        )
      )[0]?.permissions;
    // A Member who does not manage the Organization is refused loudly (the owner's delegate,
    // 2026-11-07).
    expect(await set(fx.B.limited.session, roleId, ["project.read"])).toBe("42501");
    expect(await held()).toEqual(reads);
    // Another Organization's administrator neither.
    expect(await set(fx.A.admin, roleId, ["project.read"])).toBeNull();
    expect(await held()).toEqual(reads);
    expect(await set(fx.B.admin, roleId, ["project.read"])).toBeNull();
    expect(await held()).toEqual(["project.read"]);
    expect(await set(fx.B.admin, roleId, reads)).toBeNull();
    expect(await held()).toEqual(reads);
    // Any other permission is kept as it is, and the Admin Role holds every one.
    expect(await set(fx.B.admin, roleId, [...reads, "project.write"])).toBe("23514");
    expect(await set(fx.B.admin, roleId, ["project.export"])).toBe("23514");
    expect(await set(fx.B.admin, fx.B.adminRoleId, ["project.read"])).toBe("23514");
    expect(await as(fx.B.admin).state("UPDATE roles SET name = 'x' WHERE id = $1", [roleId])).toBe(
      "42501",
    );
    // Each permission once, and export only where the Role reads (review N1).
    expect(await set(fx.B.admin, roleId, [...reads, "project.export"])).toBe("23514");
    expect(await set(fx.B.admin, roleId, ["project.export"])).toBe("23514");
  });

  it("lets only an administrator make a role, and only grants a member may make (review N11)", async () => {
    const role = (name: string, permissions: string[]) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      name: `${name} ${uuidv7()}`,
      permissions,
      created_by_actor_id: fx.B.adminActorId,
    });
    const limited = as(fx.B.limited.session);
    // The reviewer's probe: a Member no grant lets administer makes a role that administers.
    expect(await limited.insert("roles", role("Escalated", ["org.manage"]))).toBe("42501");
    expect(await limited.insert("roles", role("Plain", ["project.read"]))).toBe("42501");
    const made = role("Made", ["project.read"]);
    expect(await as(fx.B.admin).insert("roles", made)).toBeNull();
    // Nor does that Member grant a role, to themselves or anyone.
    const grant = (roleId: string, projectId: string | null) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      member_id: fx.B.limited.memberId,
      role_id: roleId,
      project_id: projectId,
      created_by_actor_id: fx.B.adminActorId,
    });
    expect(await limited.insert("role_grants", grant(fx.B.adminRoleId, null))).toBe("42501");
    expect(await limited.insert("role_grants", grant(made.id, fx.B.limited.projectId))).toBe(
      "42501",
    );
    expect(
      await as(fx.B.admin).insert("role_grants", grant(made.id, fx.B.limited.projectId)),
    ).toBeNull();
  });

  it("lets whoever manages definitions make only a template's kind of role, and no one but the System a built-in one (review R2-6)", async () => {
    const admin = as(fx.B.admin);
    const role = (name: string, permissions: string[], builtin = false) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      name: `${name} ${uuidv7()}`,
      permissions,
      is_builtin: builtin,
      created_by_actor_id: fx.B.adminActorId,
    });
    expect(await admin.insert("roles", role("Built in", ["project.read"], true))).toBe("42501");
    const definer = role("Definer", ["org.definitions.manage"]);
    expect(await admin.insert("roles", definer)).toBeNull();
    const grantId = uuidv7();
    expect(
      await admin.insert("role_grants", {
        id: grantId,
        organization_id: fx.B.id,
        member_id: fx.B.limited.memberId,
        role_id: definer.id,
        project_id: null,
        created_by_actor_id: fx.B.adminActorId,
      }),
    ).toBeNull();
    try {
      const limited = as(fx.B.limited.session);
      const contributor = ["project.read", "project.cases.read_all", "project.write"];
      expect(await limited.insert("roles", role("Template", contributor))).toBeNull();
      for (const more of ["project.override", "project.waive", "project.route", "project.manage"])
        expect(await limited.insert("roles", role("Wider", [...contributor, more])), more).toBe(
          "42501",
        );
    } finally {
      await admin.state("UPDATE role_grants SET revoked_at = now() WHERE id = $1", [grantId]);
    }
  });

  it("holds the other ways to a grant: the join role, revoking, the last administrator, and how a member signs in (review R2-5)", async () => {
    const limited = as(fx.B.limited.session);
    const admin = as(fx.B.admin);
    // The join role: only whoever manages the Organization sets it, never to a role that administers.
    const join = "UPDATE organization_settings SET join_role_id = $1 WHERE organization_id = $2";
    expect(await limited.state(join, [fx.B.adminRoleId, fx.B.id])).toBe("42501");
    expect(await admin.state(join, [fx.B.adminRoleId, fx.B.id])).toBe("23514");
    // Revoking: a Member who may not grant is refused loudly, the Admin's grant included (the
    // owner's delegate, 2026-11-07).
    const held = await admin.rows<{ id: string }>(
      "SELECT id FROM role_grants WHERE member_id = $1 AND project_id IS NULL AND revoked_at IS NULL",
      [fx.B.adminMemberId],
    );
    const ids = held.map((g) => g.id);
    const revoke = "UPDATE role_grants SET revoked_at = now() WHERE id = ANY($1::uuid[])";
    expect(await limited.state(revoke, [ids])).toBe("42501");
    // The last administrator's own grant is never revoked, by anyone.
    expect(await admin.state(revoke, [ids])).toBe("23514");
    expect(
      await admin.rows(
        "SELECT id FROM role_grants WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL",
        [ids],
      ),
    ).toHaveLength(ids.length);
    // How a member signs in, and whether they are active: theirs to take, an administrator's to change.
    const identity = "UPDATE members SET idp_subject = 'taken' WHERE id = $1";
    expect(await limited.state(identity, [fx.B.adminMemberId])).toBe("42501");
    expect(
      await admin.rows<{ idp_subject: string }>("SELECT idp_subject FROM members WHERE id = $1", [
        fx.B.adminMemberId,
      ]),
    ).not.toEqual([{ idp_subject: "taken" }]);
    expect(await limited.state(identity, [fx.B.limited.memberId])).toBe("42501");
    expect(
      await limited.state("UPDATE members SET status = 'removed' WHERE id = $1", [
        fx.B.limited.memberId,
      ]),
    ).toBe("42501");
  });

  it("makes a member only by whoever manages members, and leaves a member's preferences theirs (review R3-4)", async () => {
    const limited = as(fx.B.limited.session);
    const admin = as(fx.B.admin);
    const base = { organization_id: fx.B.id };
    // Riley's probe: an Actor and an active member of her own identity, a sign-in that outlives her.
    const planted = uuidv7();
    expect(
      await limited.insert("actors", {
        id: planted,
        kind: "member",
        display_name: "Planted",
        created_by_actor_id: fx.B.limited.session.actorId,
        ...base,
      }),
    ).toBe("42501");
    const member = (actorId: string, by: string, status: string) => ({
      id: uuidv7(),
      actor_id: actorId,
      email: `planted-${actorId.slice(-6)}@b.example`,
      idp_issuer: "https://idp.example",
      idp_subject: `planted-${actorId}`,
      status,
      created_by_actor_id: by,
      ...base,
    });
    const actor = (by: string) => ({
      id: uuidv7(),
      kind: "member",
      display_name: "Made",
      created_by_actor_id: by,
      ...base,
    });
    // An administrator who manages members makes one; another kind of Actor stays open as before.
    const made = actor(fx.B.adminActorId);
    expect(await admin.insert("actors", made)).toBeNull();
    expect(
      await limited.insert("members", member(made.id, fx.B.limited.session.actorId, "active")),
    ).toBe("42501");
    expect(
      await limited.insert("members", member(made.id, fx.B.limited.session.actorId, "invited")),
    ).toBe("42501");
    expect(await admin.insert("members", member(made.id, fx.B.adminActorId, "invited"))).toBeNull();
    // Riley's other probe: the administrator's preferences, and anyone's but her own.
    for (const set of [
      "theme = 'dark'",
      "time_zone = 'Pacific/Auckland'",
      "single_key_shortcuts = NOT single_key_shortcuts",
      "work_seen_at = now()",
      "time_format = '12h'",
    ]) {
      const statement = `UPDATE members SET ${set} WHERE id = $1`;
      expect(await limited.state(statement, [fx.B.adminMemberId]), set).toBe("42501");
      expect(await admin.state(statement, [fx.B.limited.memberId]), set).toBe("42501");
    }
    expect(
      await limited.state("UPDATE members SET theme = 'dark' WHERE id = $1", [
        fx.B.limited.memberId,
      ]),
    ).toBeNull();
    await limited.query("UPDATE members SET theme = 'system' WHERE id = $1", [
      fx.B.limited.memberId,
    ]);
  });

  it("makes no role holding a permission twice, or exporting where it does not read (review R3-5)", async () => {
    const admin = as(fx.B.admin);
    const role = (permissions: string[]) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      name: `Shape ${uuidv7()}`,
      permissions,
      created_by_actor_id: fx.B.adminActorId,
    });
    expect(await admin.insert("roles", role(["project.read", "project.read"]))).toBe("23514");
    expect(await admin.insert("roles", role(["project.export"]))).toBe("23514");
    expect(await admin.insert("roles", role(["project.read", "project.export"]))).toBeNull();
    // Someone who may make no role is told so, not what is wrong with the one they tried (R4-4).
    const limited = as(fx.B.limited.session);
    expect(await limited.insert("roles", role(["project.read", "project.read"]))).toBe("42501");
    expect(await limited.insert("roles", role(["project.export"]))).toBe("42501");
  });

  describe("two administrators taking each other away at once (review R3-1)", () => {
    /** A fresh Organization whose two active Members each hold an organization-wide Admin grant. */
    async function twoAdministrators() {
      const organizationId = uuidv7();
      const systemActorId = uuidv7();
      const roleId = uuidv7();
      const base = { organization_id: organizationId, created_by_actor_id: systemActorId };
      const slug = `race-${organizationId.slice(-12)}`;
      const people = ["one", "two"].map((handle) => ({
        handle,
        actorId: uuidv7(),
        memberId: uuidv7(),
        grantId: uuidv7(),
      }));
      await as({ actorId: systemActorId, organizationId }).tx(async (c) => {
        const put = (table: TableName, row: Row) => {
          const { text, values } = insertStatement(table, row);
          return c.query(text, values);
        };
        await put("organizations", {
          id: organizationId,
          name: slug,
          slug,
          system_actor_id: systemActorId,
          created_by_actor_id: systemActorId,
        });
        await put("actors", { id: systemActorId, kind: "system", display_name: "System", ...base });
        await put("roles", {
          id: roleId,
          name: "Admin",
          permissions: ["org.manage", "org.members.manage", "project.read"],
          is_builtin: true,
          ...base,
        });
        for (const p of people) {
          await put("actors", { id: p.actorId, kind: "member", display_name: p.handle, ...base });
          await put("members", {
            id: p.memberId,
            actor_id: p.actorId,
            email: `${p.handle}@${slug}.example`,
            idp_issuer: "https://idp.example",
            idp_subject: `${p.handle}-${slug}`,
            status: "active",
            ...base,
          });
          await put("role_grants", {
            id: p.grantId,
            member_id: p.memberId,
            role_id: roleId,
            project_id: null,
            ...base,
          });
        }
      });
      const [one, two] = people.map((p) => ({
        ...p,
        session: { actorId: p.actorId, organizationId },
      }));
      if (!one || !two) throw new Error("two administrators");
      return { organizationId, systemActorId, one, two };
    }

    /** The advisory locks this database's sessions wait on. */
    async function waiting(): Promise<number> {
      const r = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      );
      return r.rows[0]?.n ?? 0;
    }

    /**
     * Two sessions, each its own administrator, run `first` and `second` in open transactions: the
     * first commits only once the second waits, and the second then fails, never both succeeding.
     */
    async function race(
      org: Awaited<ReturnType<typeof twoAdministrators>>,
      first: [string, unknown[]],
      second: [string, unknown[]],
    ): Promise<string | undefined> {
      const sessions = [
        new Client({ connectionString: databaseUrl() }),
        new Client({ connectionString: databaseUrl() }),
      ] as const;
      await Promise.all(sessions.map((s) => s.connect()));
      const [a, b] = sessions;
      try {
        await a.query("BEGIN");
        await bindSession(a, org.one.session, "ofrecord_app");
        await a.query(...first);
        await b.query("BEGIN");
        await bindSession(b, org.two.session, "ofrecord_app");
        const blocked = b.query(...second).then(
          () => undefined,
          (error: { code?: string }) => error.code,
        );
        await expect.poll(waiting, { timeout: 5000 }).toBe(1);
        await a.query("COMMIT");
        const code = await blocked;
        await b.query(code === undefined ? "COMMIT" : "ROLLBACK");
        return code;
      } finally {
        await Promise.all(sessions.map((s) => s.end()));
      }
    }

    /** The active Members of `org` who still hold the right to manage members organization-wide. */
    const managers = async (org: Awaited<ReturnType<typeof twoAdministrators>>) =>
      (
        await as({ actorId: org.systemActorId, organizationId: org.organizationId }).rows<{
          id: string;
        }>(
          `SELECT DISTINCT m.id FROM members m JOIN role_grants g ON g.member_id = m.id
             JOIN roles r ON r.id = g.role_id
            WHERE m.status = 'active' AND g.project_id IS NULL AND g.revoked_at IS NULL
              AND 'org.members.manage' = ANY(r.permissions)`,
        )
      ).map((r) => r.id);

    const revoke = "UPDATE role_grants SET revoked_at = now() WHERE id = $1";
    const remove = "UPDATE members SET status = 'removed' WHERE id = $1";

    it("keeps one when each revokes the other's grant", async () => {
      const org = await twoAdministrators();
      expect(await race(org, [revoke, [org.two.grantId]], [revoke, [org.one.grantId]])).toBe(
        "23514",
      );
      expect(await managers(org)).toEqual([org.one.memberId]);
    });

    it("keeps one when each revokes their own grant", async () => {
      const org = await twoAdministrators();
      expect(await race(org, [revoke, [org.one.grantId]], [revoke, [org.two.grantId]])).toBe(
        "23514",
      );
      expect(await managers(org)).toEqual([org.two.memberId]);
    });

    it("keeps one when each removes the other", async () => {
      const org = await twoAdministrators();
      expect(await race(org, [remove, [org.two.memberId]], [remove, [org.one.memberId]])).toBe(
        "23514",
      );
      expect(await managers(org)).toEqual([org.one.memberId]);
    });
  });

  it("lets a mismatched pair write nothing", async () => {
    const s = as(mismatched());
    expect(
      await s.insert("role_grants", {
        id: uuidv7(),
        organization_id: fx.B.id,
        member_id: fx.B.adminMemberId,
        role_id: fx.B.adminRoleId,
        created_by_actor_id: fx.B.adminActorId,
      }),
    ).toBe("42501");
    const intruder = uuidv7();
    expect(
      await s.insert("actors", {
        id: intruder,
        organization_id: fx.B.id,
        kind: "member",
        display_name: "Intruder",
        created_by_actor_id: intruder,
      }),
    ).toBe("42501");
  });

  it("shows a disabled Actor nothing", async () => {
    const s = fx.B.limited.session;
    // No operation disables an Actor yet and `ofrecord_app` may not.
    const setDisabledAt = (value: string | null) =>
      ownerWrite("actors", "UPDATE actors SET disabled_at = $2 WHERE id = $1", [s.actorId, value]);
    await setDisabledAt(new Date().toISOString());
    try {
      expect(await visibleIds("cases", s)).toEqual([]);
      expect(await visibleIds("members", s)).toEqual([]);
    } finally {
      await setDisabledAt(null);
    }
  });

  it("resolves an Organization by slug before a session exists, and nothing else", async () => {
    const s = { organizationSlug: fx.A.slug };
    expect(await as(s).rows("SELECT id, slug FROM organizations")).toEqual([
      { id: fx.A.id, slug: fx.A.slug },
    ]);
    expect(await visibleIds("members", s)).toEqual([]);
    expect(await visibleIds("projects", s)).toEqual([]);
    // A bound session that also names another Organization's slug reads only its own.
    expect(
      await visibleIds("organizations", { ...fx.B.admin, organizationSlug: fx.A.slug }),
    ).toEqual([fx.B.id]);
  });

  it("lets a sign-in find one Member by its identity provider claims, and nothing else", async () => {
    expect(await visibleIds("members", signIn())).toEqual([fx.A.adminMemberId]);
    expect(await visibleIds("members", { organizationId: fx.A.id })).toEqual([]);
    // A failed sign-in is still recorded, under the Organization's system Actor and no other.
    const failed = (createdBy: string) =>
      as({ organizationId: fx.A.id }).insert("audit_events", {
        id: uuidv7(),
        organization_id: fx.A.id,
        kind: "sign_in.failed",
        channel: "web",
        created_by_actor_id: createdBy,
        occurred_at: new Date(),
      });
    expect(await failed(fx.A.adminActorId)).toBe("42501");
    expect(await failed(fx.A.systemActorId)).toBeNull();
  });

  it("lets an emailed link be redeemed by its hash alone, and reveals no other link", async () => {
    const [p] = fx.A.projects;
    expect(await visibleIds("magic_links", { magicLinkHash: p.magicLinkHash })).toEqual([
      p.magicLinkId,
    ]);
    expect(await visibleIds("magic_links", { organizationId: fx.A.id })).toEqual([]);
    expect(await visibleIds("assignments", { magicLinkHash: p.magicLinkHash })).toEqual([]);
  });

  it("shows a ready package by its hash alone, and nothing else", async () => {
    const auditPackageHash = "2".repeat(64);
    const projects = [...fx.A.projects, ...fx.B.projects];
    // Every fixture package that is ready shares this hash, so each is found, in any Organization.
    expect(await visibleIds("audit_packages", { auditPackageHash })).toEqual(
      projects.map((p) => p.auditPackageId).sort(),
    );

    // A queued package has no hash; another hash, or none, finds nothing.
    expect(await visibleIds("audit_packages", { auditPackageHash: "9".repeat(64) })).toEqual([]);
    for (const table of [
      "cases",
      "audit_package_cases",
      "assignments",
      "decisions",
      "files",
      "case_history",
    ] as const)
      expect(await visibleIds(table, { auditPackageHash })).toEqual([]);
  });

  it("answers a pasted link's Organization and Members by two functions of ids alone, and opens no row (CMP-7, review N2)", async () => {
    const [p] = fx.A.projects;
    const ask = (sql: string, params: unknown[]) => as({}).rows(sql, params);
    expect(
      await ask("SELECT chat_workspace_organization($1, $2) AS id", ["slack", `T${p.id}`]),
    ).toEqual([{ id: fx.A.id }]);
    expect(
      await ask("SELECT chat_workspace_organization($1, $2) AS id", ["teams", `T${p.id}`]),
    ).toEqual([{ id: null }]);
    expect(
      await ask("SELECT * FROM chat_account_members($1, $2, $3)", [
        "teams",
        p.id,
        fx.A.adminActorId,
      ]),
    ).toEqual([{ organization_id: fx.A.id, actor_id: fx.A.adminActorId }]);
    expect(
      await ask("SELECT * FROM chat_account_members($1, $2, $3)", [
        "teams",
        p.id,
        fx.B.adminActorId,
      ]),
    ).toEqual([]);
    // The settings the functions scope by open nothing to the application's own reads.
    const named = await as({}).tx(async (c) => {
      await c.query("SELECT set_config('app.records_chat_platform', 'slack', true)");
      await c.query("SELECT set_config('app.records_chat_tenant', $1, true)", [`T${p.id}`]);
      return (await c.query("SELECT id FROM chat_workspaces")).rows;
    });
    expect(named).toEqual([]);
  });

  it("shows a notice to its recipient alone, never to another reader of its Project (ADR 0012)", async () => {
    const [mine, other] = fx.B.projects;
    const seen = await visibleIds("notifications", reader);
    expect(seen).not.toContain(mine.notificationId);
    expect(seen).not.toContain(fx.B.orgNotificationId);
    const recipient = await visibleIds("notifications", fx.B.admin);
    expect(recipient).toEqual(
      expect.arrayContaining([mine.notificationId, other.notificationId, fx.B.orgNotificationId]),
    );
  });

  it("keeps a Project-only reader out of the other Project's events", async () => {
    const [mine, other] = fx.B.projects;
    const packageEvent = fx.B.limited.packages.adminsEvent;
    const ofProject = (projectId: string) =>
      fx.rows.filter((r) => r.table === "events" && r.projectId === projectId).map((r) => r.id);
    const seen = await visibleIds("events", reader);
    expect(seen).toEqual(expect.arrayContaining([mine.eventId, fx.B.orgEventId, packageEvent]));
    expect(seen.filter((id) => ofProject(other.id).includes(id))).toEqual([]);
    // The Admin, whose grant is Organization-wide and who wrote them, sees both Projects' events.
    const admins = (projectId: string) =>
      fx.rows
        .filter(
          (r) =>
            r.table === "events" &&
            r.projectId === projectId &&
            r.createdByActorId === fx.B.adminActorId,
        )
        .map((r) => r.id);
    expect(await visibleIds("events", fx.B.admin)).toEqual(
      expect.arrayContaining([...admins(mine.id), ...admins(other.id), fx.B.orgEventId]),
    );
  });

  describe("an event read by its subject's rule (ADR 0011)", () => {
    /** Whether each of `sessions` reads an event the System Actor writes in B's first Project, rolled back. */
    const readBy = (event: { type: string; subjectId: string }, sessions: Session[]) =>
      as(fx.B.system).tx(
        async (c) => {
          const id = uuidv7();
          const { text, values } = insertStatement("events", {
            id,
            organization_id: fx.B.id,
            project_id: fx.B.projects[0].id,
            type: event.type,
            subject_id: event.subjectId,
            payload: {},
            occurred_at: new Date(),
            created_by_actor_id: fx.B.systemActorId,
          });
          await c.query(text, values);
          const seen: boolean[] = [];
          for (const session of sessions) {
            await applySession(c, session);
            seen.push((await c.query("SELECT 1 FROM events WHERE id = $1", [id])).rows.length > 0);
          }
          return seen;
        },
        { commit: false },
      );

    it("keeps an event of a kind no rule names from every reader of its Project but the System (deny by default)", async () => {
      const event = { type: "unnamed.changed", subjectId: uuidv7() };
      expect(await readBy(event, [fx.B.admin, fx.B.limited.session, fx.B.system])).toEqual([
        false,
        false,
        true,
      ]);
    });

    it("shows a document_version event only to those who can open its Document, its uploader among them (owner, 31 October)", async () => {
      // The Admin's Document, cited by the Admin's Case alone, which the requester cannot open.
      const admins = {
        type: "document_version.ready",
        subjectId: fx.B.projects[0].documentVersionId,
      };
      expect(await readBy(admins, [fx.B.limited.session, fx.B.admin])).toEqual([false, true]);
      // The requester's own upload, cited by their own Case.
      const own = {
        type: "document_version.ready",
        subjectId: fx.B.limited.started.documentVersionId,
      };
      expect(await readBy(own, [fx.B.limited.session])).toEqual([true]);
    });

    /** The kinds read through their subject's own row, and the table each subject is a row of. */
    const subjectTables = {
      document: "documents",
      document_version: "document_versions",
      record: "records",
      comment: "comments",
      draft: "drafts",
      meeting: "meetings",
      transcript: "meetings",
      export: "exports",
      import: "import_jobs",
    } as const;

    /**
     * Two Meetings in the requester's Project with the requester their one Member attendee: one
     * about no Case, which every reader of the Project reads, so its transcript is theirs and not
     * the Admin's; and one about a Case they cannot read, which hides the Meeting from them, so its
     * transcript is no one's of the three (ADR 0018, section 7).
     */
    const attendedByRequester = async (c: Queryable) => {
      const [open, hidden] = [uuidv7(), uuidv7()];
      const base = {
        organization_id: fx.B.id,
        project_id: fx.B.limited.projectId,
        created_by_actor_id: fx.B.systemActorId,
      };
      const attendee = { name: "Requester", kind: "member", actor_id: fx.B.limited.actorId };
      const rows: [TableName, Row][] = [
        ["meetings", { id: open, title: "Intake call", starts_at: new Date(), source: "ofrecord" }],
        [
          "meetings",
          { id: hidden, title: "Vendor call", starts_at: new Date(), source: "ofrecord" },
        ],
        [
          "meeting_cases",
          { id: uuidv7(), meeting_id: hidden, case_id: fx.B.limited.shared.caseId },
        ],
        ["meeting_attendees", { id: uuidv7(), meeting_id: open, ...attendee }],
        ["meeting_attendees", { id: uuidv7(), meeting_id: hidden, ...attendee }],
      ];
      for (const [table, row] of rows) {
        const { text, values } = insertStatement(table, { ...row, ...base });
        await c.query(text, values);
      }
      return [open, hidden];
    };

    /** One event of `kind` about each of `subjects`, by B's System Actor in no Project; their ids. */
    const subjectEvents = async (c: Queryable, kind: string, subjects: string[]) => {
      const ids: string[] = [];
      for (const subjectId of subjects) {
        const id = uuidv7();
        const { text, values } = insertStatement("events", {
          id,
          organization_id: fx.B.id,
          project_id: null,
          type: `${kind}.changed`,
          subject_id: subjectId,
          payload: {},
          occurred_at: new Date(),
          created_by_actor_id: fx.B.systemActorId,
        });
        await c.query(text, values);
        ids.push(id);
      }
      return ids;
    };

    /** Whether one Member reads an event and its subject, and reads the Meeting but attends none. */
    interface Read {
      subjectId: string;
      requester: boolean;
      event: boolean;
      subject: boolean;
      unattended: boolean;
    }

    /**
     * An event about each of B's subjects of `kind`, written as the System Actor in no Project, so
     * neither its writer nor its scope decides, and whether each of B's Members reads it and its
     * subject: for a transcript, the Meeting, and only as one of its Member attendees.
     */
    const subjectReads = (kind: keyof typeof subjectTables) =>
      as(fx.B.system).tx(
        async (c) => {
          const table = subjectTables[kind];
          const subjects = fx.rows
            .filter((r) => r.table === table && r.organizationId === fx.B.id)
            .map((r) => r.id);
          const theirs = kind === "transcript" ? await attendedByRequester(c) : [];
          subjects.push(...theirs);
          const events = await subjectEvents(c, kind, subjects);
          const ids = (sql: string, values: unknown[] = []) =>
            c.query<{ id: string }>(sql, values).then((r) => new Set(r.rows.map((row) => row.id)));
          const reads: Read[] = [];
          for (const session of [fx.B.admin, fx.B.limited.session, fx.B.limited.other.session]) {
            const requester = session === fx.B.limited.session;
            await applySession(c, session);
            const seen = await ids("SELECT subject_id AS id FROM events WHERE id = ANY($1)", [
              events,
            ]);
            const read = await ids(`SELECT id FROM ${table}`);
            const attended =
              kind === "transcript"
                ? await ids(
                    "SELECT meeting_id AS id FROM meeting_attendees WHERE actor_id = app_actor_id() AND kind = 'member'",
                  )
                : read;
            reads.push(
              ...subjects.map((id) => ({
                subjectId: id,
                requester,
                event: seen.has(id),
                subject: read.has(id) && attended.has(id),
                unattended: read.has(id) && !attended.has(id),
              })),
            );
          }
          return { reads, hidden: theirs[1] };
        },
        { commit: false },
      );

    it.each(Object.keys(subjectTables) as (keyof typeof subjectTables)[])(
      "shows a %s event to exactly those who read its subject, with a reader and a non-reader among B's Members",
      async (kind) => {
        const { reads, hidden } = await subjectReads(kind);
        expect(reads.filter((r) => r.event !== r.subject)).toEqual([]);
        expect(reads.some((r) => r.subject)).toBe(true);
        expect(reads.some((r) => !r.subject)).toBe(true);
        // A reader of the Meeting who is not among its Member attendees reads no transcript event.
        if (kind === "transcript") expect(reads.some((r) => r.unattended)).toBe(true);
        // A Member attendee of a Meeting they cannot read reads no transcript event of it.
        if (kind === "transcript") {
          expect(reads.find((r) => r.requester && r.subjectId === hidden)).toMatchObject({
            event: false,
            subject: false,
          });
        }
      },
    );
  });

  it("shows a Project-only reader its Project's links only", async () => {
    const [mine, other] = fx.B.projects;
    expect(await visibleIds("magic_links", reader)).toEqual([mine.magicLinkId]);
    expect(
      await as(reader).insert(
        "magic_links",
        rowOf.magicLink(fx.B, other, {
          actor_id: reader.actorId,
          created_by_actor_id: reader.actorId,
        }),
      ),
      // The Assignment is in a Project the Member cannot see, so it is not found.
    ).toBe("23503");
  });

  it("lets a request find its session by the token hash alone, and nothing else", async () => {
    expect(await visibleIds("sessions", tokenOnly())).toEqual([fx.A.sessionId]);
    // With no Actor bound, the Organization setting alone shows no session.
    expect(await visibleIds("sessions", { organizationId: fx.A.id })).toEqual([]);
    // A bound session sees its Organization's sessions and cannot forge one for another.
    expect(await visibleIds("sessions", fx.A.admin)).toEqual([fx.A.sessionId]);
    expect(await as(fx.A.admin).insert("sessions", rowOf.session(fx.B))).toBe("42501");
  });

  it("lets a request find an OAuth connection by the hash of its code or a token alone, and nothing else", async () => {
    const projectId = fx.A.projects[0]?.id as string;
    const grants = (await as(fx.A.admin).ids("oauth_grants")).filter((id) =>
      fixtureIds("oauth_grants").has(id),
    );
    const ofProject = fx.rows.find(
      (r) => r.table === "oauth_grants" && r.values.code_hash === sha256Hex(`code-${projectId}`),
    )?.id;
    expect(grants).toContain(ofProject);
    for (const hash of [
      sha256Hex(`code-${projectId}`),
      sha256Hex(`access-${projectId}`),
      sha256Hex(`refresh-${projectId}`),
    ]) {
      expect(await visibleIds("oauth_grants", { oauthSecretHash: hash })).toEqual([ofProject]);
    }
    expect(await visibleIds("oauth_grants", { oauthSecretHash: "no-such-hash" })).toEqual([]);
    // A replaced refresh token shows its own row alone, never the connection it belonged to.
    const retired = fx.rows.find(
      (r) =>
        r.table === "oauth_retired_tokens" &&
        r.values.token_hash === sha256Hex(`retired-${projectId}`),
    )?.id;
    expect(
      await visibleIds("oauth_retired_tokens", {
        oauthSecretHash: sha256Hex(`retired-${projectId}`),
      }),
    ).toEqual([retired]);
    expect(
      await visibleIds("oauth_grants", { oauthSecretHash: sha256Hex(`retired-${projectId}`) }),
    ).toEqual([]);
    expect(
      await visibleIds("oauth_retired_tokens", {
        oauthSecretHash: sha256Hex(`refresh-${projectId}`),
      }),
    ).toEqual([]);
    // The hash shows the connection alone: never the allowed client, nor anything in another table.
    expect(
      await visibleIds("oauth_clients", { oauthSecretHash: sha256Hex(`access-${projectId}`) }),
    ).toEqual([]);
    // A bound session in another Organization never sees it, whatever hash it carries.
    expect(
      await visibleIds("oauth_grants", {
        ...fx.B.admin,
        oauthSecretHash: sha256Hex(`access-${projectId}`),
      }),
    ).not.toContain(ofProject);
  });

  it("shows an App Actor only its Installation's Projects, and finds an Installation and its token by client id and hash alone", async () => {
    const projectId = fx.A.projects[0]?.id as string;
    const installation = fx.rows.find(
      (r) => r.table === "installations" && r.values.client_id === `client-${projectId}`,
    );
    const actorId = installation?.values.actor_id as string;
    const app = { organizationId: fx.A.id, actorId };
    // Row-level security reads the App Actor's grants as it reads anyone's: one Project, no other.
    expect(await visibleIds("projects", app)).toEqual([projectId]);
    // Reading a Case needs `project.cases.read_all`, which this one was not granted.
    expect(await visibleIds("cases", app)).toEqual([]);
    // Before any Actor is bound, the client id shows its Installation, and the hash its token.
    expect(
      await visibleIds("installations", { installationClientId: `client-${projectId}` }),
    ).toEqual([installation?.id]);
    expect(await visibleIds("installations", { installationClientId: "no-such-client" })).toEqual(
      [],
    );
    const token = fx.rows.find(
      (r) =>
        r.table === "installation_tokens" &&
        r.values.token_hash === sha256Hex(`token-${projectId}`),
    )?.id;
    expect(
      await visibleIds("installation_tokens", {
        installationTokenHash: sha256Hex(`token-${projectId}`),
      }),
    ).toEqual([token]);
    // The hash shows the token alone, never the Installation or anything else.
    expect(
      await visibleIds("installations", { installationTokenHash: sha256Hex(`token-${projectId}`) }),
    ).toEqual([]);
    // A bound session in another Organization never sees either.
    expect(
      await visibleIds("installation_tokens", {
        ...fx.B.admin,
        installationTokenHash: sha256Hex(`token-${projectId}`),
      }),
    ).not.toContain(token);
  });

  it("hides a Meeting about a Case the reader cannot read, and shows its transcript to its Member attendees alone (ADR 0018, section 7)", async () => {
    const { limited } = fx.B;
    const inProject = (table: string) =>
      fx.rows.find((r) => r.table === table && r.projectId === limited.projectId)?.id as string;
    const meeting = inProject("meetings");
    const segment = inProject("transcript_segments");
    const requester = {
      ...limited.session,
      visibleProjectIds: [limited.projectId],
      readAllProjectIds: [],
    };
    // The requester reads the Project but not the Admin's Case the Meeting is about.
    expect(await visibleIds("meetings", requester)).not.toContain(meeting);
    expect(await visibleIds("meeting_consent_events", requester)).toEqual([]);
    expect(await visibleIds("transcript_segments", requester)).toEqual([]);
    // The Admin, its capturer and a Member attendee, reads both.
    expect(await visibleIds("meetings", fx.B.admin)).toContain(meeting);
    expect(await visibleIds("transcript_segments", fx.B.admin)).toContain(segment);
    // The System Actor reads every Case but attended nothing, so it reads no transcript.
    expect(await visibleIds("transcript_segments", fx.B.system)).not.toContain(segment);
  });

  it("opens the records role's policies to that role alone, bound to the session's Organization (DB-2 to DB-4)", async () => {
    const copiesOf = (org: string) =>
      new Set(
        fx.rows
          .filter((r) => r.table === "held_copies" && r.organizationId === org)
          .map((r) => r.id),
      );
    const a = copiesOf(fx.A.id);
    expect(a.size).toBeGreaterThan(0);
    const read = async (role: string | null, session: Session | null, variable = false) => {
      await client.query("BEGIN");
      try {
        if (role) await client.query(`SET LOCAL ROLE ${role}`);
        if (session) await applySession(client, session);
        // The variable that opened the old branch opens nothing now, whoever sets it.
        if (variable) await client.query("SELECT set_config('app.records_function', 'on', true)");
        return (await client.query<{ id: string }>("SELECT id FROM held_copies")).rows.map(
          (r) => r.id,
        );
      } finally {
        await client.query("ROLLBACK");
      }
    };
    expect(await read("ofrecord_app", fx.A.admin, true)).toEqual([]);
    await expect(read("ofrecord_sql", fx.A.admin, true)).rejects.toThrow(/permission denied/);
    // The owner, which row security binds too.
    expect(await read(null, fx.A.admin, true)).toEqual([]);
    expect(await read("ofrecord_records", null)).toEqual([]);
    expect((await read("ofrecord_records", fx.A.admin)).sort()).toEqual([...a].sort());
    expect((await read("ofrecord_records", fx.B.admin)).filter((id) => a.has(id))).toEqual([]);
  });

  it("keeps Your notes and a calendar their owner's alone, and lets the System read a Teams transcript it fetches (wave 6, slice C)", async () => {
    const inOrg = (table: string, org: string) =>
      fx.rows.filter((r) => r.table === table && r.organizationId === org).map((r) => r.id);
    const [notes] = inOrg("personal_notes", fx.B.id);
    const all = everything(fx.B, fx.B.admin);
    // The writer reads their notes; the System, and so any other Actor of the Organization, never.
    expect(await visibleIds("personal_notes", all)).toContain(notes);
    expect(await visibleIds("personal_notes", everything(fx.B, fx.B.system))).toEqual([]);
    expect(await visibleIds("account_connections", everything(fx.B, fx.B.system))).toEqual([]);
    // The System reads the Teams transcript and summary it writes, never the one captured live.
    const teams = new Set(
      fx.rows.filter((r) => r.table === "meetings" && r.values.source === "teams").map((r) => r.id),
    );
    const segments = fx.rows.filter(
      (r) => r.table === "transcript_segments" && r.organizationId === fx.B.id,
    );
    const seenBySystem = await visibleIds("transcript_segments", everything(fx.B, fx.B.system));
    for (const segment of segments)
      expect(seenBySystem.includes(segment.id)).toBe(
        teams.has(segment.values.meeting_id as string),
      );
    expect(await visibleIds("platform_summaries", everything(fx.B, fx.B.system))).toEqual(
      inOrg("platform_summaries", fx.B.id).sort(),
    );
  });

  it("shows a case brief to its owner alone, never an administrator of another organization or the System", async () => {
    const brief = fx.rows.find((r) => r.table === "case_briefs" && r.organizationId === fx.A.id);
    expect(await visibleIds("case_briefs", fx.A.admin)).toContain(brief?.id);
    expect(await visibleIds("case_briefs", fx.A.system)).toEqual([]);
    expect(await visibleIds("case_briefs", fx.B.admin)).not.toContain(brief?.id);
  });

  it("shows a conversation with the assistant and its turns to their owner alone, never an administrator or the System", async () => {
    const conversation = fx.rows.find(
      (r) => r.table === "conversations" && r.organizationId === fx.A.id,
    );
    expect(await visibleIds("conversations", fx.A.admin)).toContain(conversation?.id);
    expect(await visibleIds("conversation_turns", fx.A.admin)).not.toEqual([]);
    expect(await visibleIds("conversations", fx.A.system)).toEqual([]);
    expect(await visibleIds("conversation_turns", fx.A.system)).toEqual([]);
    expect(await visibleIds("conversations", fx.B.admin)).not.toContain(conversation?.id);
  });

  it("shows a Draft to its owner alone, and to an administrator only for the one the audit read names", async () => {
    const draft = fx.rows.find((r) => r.table === "drafts" && r.organizationId === fx.A.id);
    // The System Actor stands for any other Actor of the Organization: it sees none of it.
    const other = fx.A.system;
    expect(await visibleIds("drafts", other)).not.toContain(draft?.id);
    expect(await visibleIds("draft_events", other)).toEqual([]);
    // Naming it reads it only for a Member who holds org.audit.read (static review A7).
    expect(await visibleIds("drafts", { ...other, draftAuditId: draft?.id as string })).toEqual([]);
    expect(
      await visibleIds("drafts", { ...fx.A.admin, draftAuditId: draft?.id as string }),
    ).toEqual(expect.arrayContaining([draft?.id]));
    // Another Organization's session never sees it, whatever it names.
    expect(
      await visibleIds("drafts", { ...fx.B.admin, draftAuditId: draft?.id as string }),
    ).toEqual(expect.not.arrayContaining([draft?.id]));
  });

  it("shows a Draft's outcome, never the Draft, to every reader of its Case, written by its owner alone (wave 6)", async () => {
    const draft = fx.rows.find((r) => r.table === "drafts" && r.organizationId === fx.A.id);
    const values = draft?.values as Record<string, string>;
    const noCases = await memberWith(["project.read"], fx.A);
    const outcome = (id: string) => [
      id,
      fx.A.id,
      values.project_id,
      values.case_id,
      draft?.id,
      values.owner_actor_id,
    ];
    const insert =
      "INSERT INTO draft_outcomes (id, organization_id, project_id, case_id, draft_id, outcome, drafted_via, drafted_at, resolved_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, 'discarded', 'mcp:example', now(), now(), $6)";
    // The owner discards it and records its outcome; each session then looks, all rolled back.
    const seen = (session: Session) =>
      as(fx.A.admin).tx(
        async (c) => {
          await c.query(
            "UPDATE drafts SET status = 'discarded', resolved_at = now(), resolved_by_actor_id = owner_actor_id WHERE id = $1",
            [draft?.id],
          );
          await c.query(insert, outcome(uuidv7()));
          await applySession(c, session);
          const outcomes = await c.query("SELECT id FROM draft_outcomes WHERE draft_id = $1", [
            draft?.id,
          ]);
          const drafts = await c.query("SELECT id FROM drafts WHERE id = $1", [draft?.id]);
          return { outcomes: outcomes.rows.length, drafts: drafts.rows.length };
        },
        { commit: false },
      );
    // The System Actor stands for any other reader of the Case: the outcome, and not the Draft.
    expect(await seen(fx.A.system)).toEqual({ outcomes: 1, drafts: 0 });
    expect(await seen(noCases)).toEqual({ outcomes: 0, drafts: 0 });
    expect(await seen(fx.B.admin)).toEqual({ outcomes: 0, drafts: 0 });
    // No one but its owner records it, and not before the Draft is resolved.
    expect(await as(fx.A.system).state(insert, outcome(uuidv7()))).toBe("42501");
    expect(await as(fx.A.admin).state(insert, outcome(uuidv7()))).toBe("42501");
  });

  describe("administration writes, refused by the database too (db C-4, service H-1)", () => {
    /** The rows a statement changed as `session`, or the SQLSTATE it failed with; rolled back. */
    const tried = (session: Session, text: string, values: unknown[] = []) =>
      as(session).tx(
        (c) =>
          c.query(text, values).then(
            (r) => r.rowCount,
            (error: { code?: string }) => error.code ?? "unknown",
          ),
        { commit: false },
      );
    const ofB = (table: TableName, values: Row = {}) => {
      const row = fx.rows.find(
        (r) =>
          r.table === table &&
          r.organizationId === fx.B.id &&
          Object.entries(values).every(([k, v]) => r.values[k] === v),
      );
      if (!row) throw new Error(`B has no ${table} row like ${JSON.stringify(values)}`);
      return row;
    };
    const projectId = () => fx.B.projects[0].id;

    it("lets only whoever manages a Project rename or archive it, and whoever may start a Case there number one", async () => {
      const contributor = await memberWith(["project.read", "project.write"]);
      const viewer = await memberWith(["project.read"]);
      const manager = await memberWith(["project.read", "project.manage"]);
      const rename = "UPDATE projects SET name = 'Renamed' WHERE id = $1";
      const archive = "UPDATE projects SET archived_at = now() WHERE id = $1";
      const number = "UPDATE projects SET next_case_number = next_case_number + 1 WHERE id = $1";
      expect(await tried(contributor, rename, [projectId()])).toBe("42501");
      expect(await tried(contributor, archive, [projectId()])).toBe("42501");
      expect(await tried(viewer, number, [projectId()])).toBe("42501");
      // A Contributor's start-case still numbers its Case on the Project it locks.
      expect(await tried(contributor, number, [projectId()])).toBe(1);
      expect(await tried(manager, rename, [projectId()])).toBe(1);
      expect(await tried(manager, archive, [projectId()])).toBe(1);
      expect(await tried(fx.B.system, rename, [projectId()])).toBe(1);
    });

    it("lets only an administrator make a Project", async () => {
      const manager = await memberWith(["project.read", "project.manage"]);
      const insert =
        "INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id) VALUES ($1, $2, 'New', $3, $4)";
      const values = (actorId: string) => [uuidv7(), fx.B.id, `new-${uuidv7()}`, actorId];
      expect(await tried(manager, insert, values(manager.actorId))).toBe("42501");
      expect(await tried(fx.B.admin, insert, values(fx.B.adminActorId))).toBe(1);
    });

    it("lets only an administrator change the Organization's settings and chat workspaces", async () => {
      const manager = await memberWith(["project.read", "project.manage", "org.members.manage"]);
      const settings =
        "UPDATE organization_settings SET case_mailbox = 'cases@b.example' WHERE id = $1";
      const settingsId = ofB("organization_settings").id;
      expect(await tried(manager, settings, [settingsId])).toBe("42501");
      expect(await tried(fx.B.admin, settings, [settingsId])).toBe(1);
      const workspace = ofB("chat_workspaces").id;
      const rename = "UPDATE chat_workspaces SET name = 'Renamed' WHERE id = $1";
      expect(await tried(manager, rename, [workspace])).toBe("42501");
      expect(await tried(fx.B.admin, rename, [workspace])).toBe(1);
      const add =
        "INSERT INTO chat_workspaces (id, organization_id, platform, tenant_id, team_id, name, scopes, token_sealed, created_by_actor_id) VALUES ($1, $2, 'slack', $3, $3, 'Another', '{}', 'sealed', $4)";
      const added = (actorId: string) => [uuidv7(), fx.B.id, `T${uuidv7()}`, actorId];
      expect(await tried(manager, add, added(manager.actorId))).toBe("42501");
      expect(await tried(fx.B.admin, add, added(fx.B.adminActorId))).toBe(1);
    });

    it("refuses a join role set by a session that no longer manages the Organization, loudly", async () => {
      // A refusal of no rows would let join.ts report success to an administrator demoted mid-request.
      const demoted = await memberWith(["project.read", "org.members.manage"]);
      const role = ofB("roles").id;
      expect(
        await tried(demoted, "UPDATE organization_settings SET join_role_id = $1", [role]),
      ).toBe("42501");
    });

    it("lets a Member grant the Check Actor only project.assignments.complete, where they manage definitions, and revoke an App's grant only as an administrator or the App", async () => {
      const member = await memberWith(["project.read", "project.write"]);
      const definer = await memberWith(["project.read", "project.definitions.manage"]);
      const check = ofB("actors", { kind: "check" }).id;
      const grant =
        "INSERT INTO actor_grants (id, organization_id, actor_id, permission, project_id, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6)";
      const granted = (by: string, permission: string) => [
        uuidv7(),
        fx.B.id,
        check,
        permission,
        projectId(),
        by,
      ];
      expect(await tried(member, grant, granted(member.actorId, "org.manage"))).toBe("42501");
      expect(
        await tried(member, grant, granted(member.actorId, "project.assignments.complete")),
      ).toBe("42501");
      expect(await tried(definer, grant, granted(definer.actorId, "org.manage"))).toBe("42501");
      // One grant is in force per Actor, Project, and permission (db A-3), so the fixture's goes first.
      await as(fx.B.system).query(
        "UPDATE actor_grants SET revoked_at = now() WHERE actor_id = $1 AND project_id = $2 AND revoked_at IS NULL",
        [check, projectId()],
      );
      expect(
        await tried(definer, grant, granted(definer.actorId, "project.assignments.complete")),
      ).toBe(1);
      const app = ofB("actors", { kind: "app" }).id;
      const appGrant = ofB("actor_grants", { actor_id: app }).id;
      const revoke = "UPDATE actor_grants SET revoked_at = now() WHERE id = $1";
      expect(await tried(member, revoke, [appGrant])).toBe("42501");
      expect(await tried(fx.B.admin, revoke, [appGrant])).toBe(1);
      expect(await tried({ actorId: app, organizationId: fx.B.id }, revoke, [appGrant])).toBe(1);
    });

    it("refuses a change of a join domain or of an App's Installation, by anyone who may not make it, loudly (owner, 2026-11-07)", async () => {
      const member = await memberWith(["project.read", "project.write"]);
      const domain = ofB("join_domains").id;
      const unverify =
        "UPDATE join_domains SET verified_at = NULL, verified_by = NULL WHERE id = $1";
      expect(await tried(member, unverify, [domain])).toBe("42501");
      expect(await tried(fx.B.admin, unverify, [domain])).toBe(1);
      const installation = ofB("installations").id;
      const rename = "UPDATE installations SET name = 'Renamed' WHERE id = $1";
      expect(await tried(member, rename, [installation])).toBe("42501");
      expect(await tried(fx.B.admin, rename, [installation])).toBe(1);
      const app = ofB("installations").values.actor_id as string;
      expect(await tried({ actorId: app, organizationId: fx.B.id }, rename, [installation])).toBe(
        1,
      );
    });

    it("lets only whoever manages members, or a Project's assignments, correct a participant's address", async () => {
      const member = await memberWith(["project.read", "project.write"]);
      const sender = await memberWith(["project.read", "project.assignments.manage"]);
      const participant = ofB("external_participants").id;
      const correct =
        "UPDATE external_participants SET email = 'pat@corrected.example' WHERE id = $1";
      expect(await tried(member, correct, [participant])).toBe("42501");
      expect(await tried(sender, correct, [participant])).toBe(1);
      expect(await tried(fx.B.admin, correct, [participant])).toBe(1);
    });
  });

  it("lets a rule or a mode be written only at a layer its writer manages: the Organization's with org.manage, a Project's with project.manage, a person's by them (DB1)", async () => {
    const [mine, other] = fx.B.projects;
    const manager = await memberWith(["project.read", "project.manage"]);
    const rule = (
      session: { actorId: string },
      layer: string,
      extra: Record<string, unknown> = {},
    ) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      rule_id: uuidv7(),
      version: 1,
      layer,
      effect: "deny",
      name: "Nothing through clients",
      operations: ["create-comment"],
      examples: JSON.stringify([]),
      created_by_actor_id: session.actorId,
      ...extra,
    });
    const write = (session: Session, row: Record<string, unknown>) =>
      as(session).insert("permission_rules", row);
    // A plain Member may not write the Organization's rules, nor a Project's, nor another's own.
    expect(await write(reader, rule(reader, "organization"))).toBe("42501");
    expect(await write(reader, rule(reader, "project", { project_id: mine.id }))).toBe("42501");
    expect(await write(reader, rule(reader, "person", { owner_actor_id: fx.B.adminActorId }))).toBe(
      "42501",
    );
    expect(
      await write(reader, rule(reader, "person", { owner_actor_id: reader.actorId })),
    ).toBeNull();
    // Whoever manages a Project writes its rules, and no other Project's, nor the Organization's.
    expect(await write(manager, rule(manager, "project", { project_id: mine.id }))).toBeNull();
    expect(await write(manager, rule(manager, "project", { project_id: other.id }))).toBe("42501");
    expect(await write(manager, rule(manager, "organization"))).toBe("42501");
    expect(await write(fx.B.admin, rule(fx.B.admin, "organization"))).toBeNull();
    // Modes the same: a plain Member's change to the Organization's mode changes nothing.
    const modes = (session: Session) =>
      as(session).tx(
        async (c) =>
          (
            await c.query(
              "UPDATE permission_modes SET modes = '{read_only}' WHERE organization_id = $1 AND layer <> 'person'",
              [fx.B.id],
            )
          ).rowCount,
        { commit: false },
      );
    expect(await modes(reader)).toBe(0);
    expect(await modes(fx.B.admin)).toBeGreaterThan(0);
  });

  it("lists the Organizations an identity is an active Member of only to a request with no Actor and no Organization", async () => {
    const identity = { idpIssuer: "https://idp.example", idpSubject: `ada-${fx.A.slug}` };
    expect(await visibleIds("organizations", identity)).toEqual([fx.A.id]);
    expect(await visibleIds("organizations", { idpIssuer: identity.idpIssuer })).toEqual([]);
    expect(await visibleIds("members", { ...identity, organizationId: fx.B.id })).toEqual([]);
  });

  it("lets a worker session read jobs, events, and Organizations' settings across Organizations, and nothing else", async () => {
    const s = { worker: true };
    expect(await visibleIds("jobs", s)).toEqual(all("jobs"));
    expect(await visibleIds("events", s)).toEqual(all("events"));
    expect(await visibleIds("organizations", s)).toEqual(all("organizations"));
    expect(await visibleIds("organization_settings", s)).toEqual(all("organization_settings"));
    const settings = fx.rows.find((r) => r.table === "organization_settings")?.id;
    expect(
      (
        await as(s).query(
          "UPDATE organization_settings SET profile_ceiling_seen = 'off' WHERE id = $1",
          [settings],
        )
      ).rowCount,
    ).toBe(0);
    expect(await visibleIds("cases", s)).toEqual([]);
    expect(await visibleIds("audit_events", s)).toEqual([]);
    const job = fx.B.projects[0].openJobId;
    expect(await as(s).state("UPDATE jobs SET locked_at = now() WHERE id = $1", [job])).toBeNull();
    expect(
      await as(s).state("UPDATE jobs SET organization_id = $2 WHERE id = $1", [job, fx.A.id]),
    ).toBe("42501");
  });

  it("answers the worker which Organizations hold a lapsed refresh grace by ids alone, and shows it no grant (review N4)", async () => {
    const grant = fx.rows.find((r) => r.table === "oauth_grants" && r.organizationId === fx.A.id);
    if (!grant) throw new Error("no fixture grant");
    const grace = (until: string | null) =>
      ownerWrite(
        "oauth_grants",
        until === null
          ? "UPDATE oauth_grants SET grace_hash = NULL, grace_answer = NULL, grace_until = NULL WHERE id = $1"
          : `UPDATE oauth_grants SET grace_hash = repeat('a', 64), grace_answer = 'sealed', grace_until = ${until} WHERE id = $1`,
        [grant.id],
      );
    await grace("now() - interval '1 minute'");
    try {
      const worker = { worker: true };
      expect(await visibleIds("oauth_grants", worker)).toEqual([]);
      expect(await as(worker).rows("SELECT oauth_grace_due() AS id")).toEqual([{ id: fx.A.id }]);
      expect(await as(fx.A.admin).state("SELECT oauth_grace_due()")).toBe("42501");
      await grace("now() + interval '1 minute'");
      expect(await as(worker).rows("SELECT oauth_grace_due() AS id")).toEqual([]);
    } finally {
      await grace(null);
    }
  });

  it("refuses a row that names another Organization's Actor, Record, or File", async () => {
    const s = as(fx.B.admin);
    const [b] = fx.B.projects;
    const [a] = fx.A.projects;
    const comment = (overrides: Record<string, string>) =>
      s.insert("comments", rowOf.comment(fx.B, b, overrides));
    expect(await comment({ author_actor_id: fx.A.adminActorId })).toBe("23503");
    expect(await comment({ created_by_actor_id: fx.A.adminActorId })).toBe("23503");
    expect(
      await s.insert("document_versions", rowOf.documentVersion(fx.B, b, { file_id: a.fileId })),
    ).toBe("23503");
    expect(
      await s.state("UPDATE decisions SET superseded_by_history_id = $2 WHERE id = $1", [
        b.decisionId,
        a.decideHistoryId,
      ]),
    ).toBe("23503");
  });

  it("refuses a write into another Organization", async () => {
    const s = as(fx.A.admin);
    expect(
      await s.insert("roles", {
        id: uuidv7(),
        organization_id: fx.B.id,
        name: "Intruder",
        created_by_actor_id: fx.A.adminActorId,
      }),
    ).toBe("42501");
    const [, p] = fx.B.projects;
    expect(
      await s.insert("cases", {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: p.id,
        process_id: p.processId,
        process_version_id: p.processVersionId,
        record_id: p.recordId,
        number: 99,
        title: "Case 99",
        created_by_actor_id: fx.A.adminActorId,
        started_at: new Date(),
      }),
      // The Process it names is not visible, so it is not found before the policy is checked.
    ).toBe("23503");
  });

  it("lets an Organization alone set its settings, and no other Organization change them", async () => {
    const row = (org: { id: string }) =>
      fx.rows.find((r) => r.table === "organization_settings" && r.organizationId === org.id)?.id;
    const set = (session: Session, id: string | undefined, column = "checks_ceiling") =>
      as(session).query(`UPDATE organization_settings SET ${column} = 'off' WHERE id = $1`, [id]);
    expect((await set(fx.A.admin, row(fx.B))).rowCount).toBe(0);
    expect((await set(fx.A.admin, row(fx.B), "profile_ceiling_seen")).rowCount).toBe(0);
    // Nor its working calendar (wave 4), which the service writes whole.
    const calendar = (session: Session, id: string | undefined) =>
      as(session).query(
        `UPDATE organization_settings SET calendar_time_zone = 'UTC', calendar_working_days = '{1,2,3,4,5}', calendar_holidays = 'none' WHERE id = $1`,
        [id],
      );
    expect((await calendar(fx.A.admin, row(fx.B))).rowCount).toBe(0);
    expect(
      await as(fx.A.admin).insert("organization_settings", {
        id: uuidv7(),
        organization_id: fx.B.id,
        created_by_actor_id: fx.A.adminActorId,
      }),
    ).toBe("42501");
    // Rolled back, so the fixture keeps its value.
    const own = await as(fx.A.admin).tx(
      async (c) =>
        (
          await c.query(
            `UPDATE organization_settings SET checks_ceiling = NULL, profile_ceiling_seen = 'decide', calendar_time_zone = 'America/New_York', calendar_working_days = '{1,2,3,4,5}', calendar_holidays = 'us_federal', reminder_first_after_days = 1, reminder_every_days = 2, reminder_warn_before_days = 1, reminder_max = 5 WHERE id = $1`,
            [row(fx.A)],
          )
        ).rowCount,
      { commit: false },
    );
    expect(own).toBe(1);
  });

  it("refuses a row that names a Project of another Organization", async () => {
    const s = as(fx.B.admin);
    const object = (organizationId: string, projectId: string) =>
      s.insert("objects", {
        id: uuidv7(),
        organization_id: organizationId,
        project_id: projectId,
        name: "X",
        plural_name: "Xs",
        slug: "x",
        created_by_actor_id: fx.B.adminActorId,
      });
    // A visible Project under the wrong Organization passes the policy and fails the composite key.
    expect(await object(fx.A.id, fx.B.projects[0].id)).toBe("23503");
    // A Project the session cannot see is refused by the policy.
    expect(await object(fx.B.id, fx.A.projects[0].id)).toBe("42501");
  });

  it("keeps a Project-only reader out of the other Project's Views and Files", async () => {
    const [mine, other] = fx.B.projects;
    const seenViews = await visibleIds("views", reader);
    expect(seenViews).not.toContain(other.sharedViewId);
    expect(seenViews).not.toContain(other.ownViewId);
    expect(seenViews).toContain(mine.sharedViewId);
    expect(seenViews).not.toContain(mine.ownViewId);
    const seenFiles = await visibleIds("files", reader);
    expect(seenFiles).toContain(mine.fileId);
    expect(seenFiles).toContain(mine.renditionFileId);
    expect(seenFiles).not.toContain(other.fileId);
    expect(seenFiles).not.toContain(other.renditionFileId);
  });

  it("shows a Project-only reader its Project's Audit packages and their Files only", async () => {
    const [mine, other] = fx.B.projects;
    const { packages } = fx.B.limited;
    expect(await visibleIds("audit_packages", reader)).toEqual(
      [
        mine.auditPackageId,
        mine.severalPackageId,
        packages.several,
        packages.admins,
        packages.adminsOfStarted,
      ].sort(),
    );
    const files = await visibleIds("files", reader);
    // Created by the Admin and named by no Version or Rendition: visible through the package alone.
    expect(files).toContain(mine.auditPackageFileId);
    expect(files).not.toContain(other.auditPackageFileId);
    expect(
      await as(reader).insert(
        "audit_packages",
        rowOf.auditPackage(fx.B, other, { created_by_actor_id: reader.actorId }),
      ),
      // The Case is in a Project the Member cannot see, so it is not found.
    ).toBe("23503");
  });

  describe("case ownership", () => {
    const lee = () => fx.B.limited;

    it("lets a member without read_all read only the cases they started, were asked on, or decided on", async () => {
      const { session, started, asked, loose, decided } = lee();
      const [mine, other] = fx.B.projects;
      expect(await visibleIds("cases", session)).toEqual(
        [started.caseId, asked.caseId, decided.caseId].sort(),
      );
      expect(await visibleIds("records", session)).toEqual(
        [
          started.recordId,
          asked.recordId,
          decided.recordId,
          loose.recordId,
          fx.B.partyRecordId,
        ].sort(),
      );
      // The Admin's Documents are read through the Evidence that cites them on their own cases.
      expect(await visibleIds("documents", session)).toEqual(
        [started.documentId, asked.documentId, decided.documentId, loose.documentId].sort(),
      );
      expect(await visibleIds("assignments", session)).toEqual([asked.assignmentId]);
      expect(await visibleIds("decisions", session)).toEqual([decided.decisionId]);
      for (const p of [mine, other]) {
        expect(await visibleIds("cases", session)).not.toContain(p.caseId);
        expect(await visibleIds("files", session)).not.toContain(p.fileId);
      }
    });

    it("lets a holder of read_all read every case", async () => {
      const { started, asked, shared, decided, other: kit } = lee();
      const [mine, other] = fx.B.projects;
      const first = [mine.caseId, started.caseId, asked.caseId, shared.caseId, decided.caseId];
      expect(await visibleIds("cases", fx.B.admin)).toEqual(
        [...first, kit.caseId, other.caseId].sort(),
      );
      expect(await visibleIds("cases", reader)).toEqual([...first, kit.caseId].sort());
    });

    it("shows each row the fixture shares between cases to exactly the sessions it belongs to", async () => {
      const { session, started, asked, shared, decided, other: kit, checkRuns, packages } = lee();
      const sessions = { lee: session, kit: kit.session, admin: fx.B.admin, reader };
      type Reader = keyof typeof sessions;
      const rows: [TableName, string, Reader[], string][] = [
        [
          "cases",
          shared.caseId,
          ["admin", "reader"],
          "the Admin's case about the requester's record",
        ],
        ["records", started.recordId, ["lee", "admin", "reader"], "a record two cases name"],
        [
          "document_versions",
          asked.documentVersionId,
          ["lee", "admin", "reader"],
          "a version two cases cite",
        ],
        [
          "document_versions",
          started.newerVersionId,
          ["lee", "admin", "reader"],
          "an uncited newer version of the requester's document",
        ],
        ["cases", decided.caseId, ["lee", "admin", "reader"], "a case the requester decided on"],
        ["decisions", decided.decisionId, ["lee", "admin", "reader"], "the requester's decision"],
        ["cases", kit.caseId, ["kit", "admin", "reader"], "the second requester's case"],
        ["records", kit.recordId, ["kit", "admin", "reader"], "the second requester's record"],
        [
          "documents",
          kit.documentId,
          ["kit", "admin", "reader"],
          "the second requester's document",
        ],
        [
          "document_versions",
          kit.documentVersionId,
          ["kit", "admin", "reader"],
          "the second requester's version",
        ],
        [
          "check_runs",
          checkRuns.started,
          ["lee", "admin", "reader"],
          "a run on the requester's case",
        ],
        ["check_runs", checkRuns.loose, ["lee"], "the requester's run on no case"],
        ["check_runs", checkRuns.adminLoose, ["admin"], "the Admin's run on no case"],
        [
          "audit_packages",
          packages.several,
          ["lee", "admin", "reader"],
          "the requester's package of several cases",
        ],
        [
          "audit_package_cases",
          packages.severalCase,
          ["lee", "admin", "reader"],
          "a case the requester's package names",
        ],
        [
          "audit_packages",
          packages.admins,
          ["admin", "reader"],
          "the Admin's package of several cases, one of them the requester's",
        ],
        [
          "events",
          packages.adminsEvent,
          ["admin", "reader"],
          "the Admin's package-of-several event",
        ],
        [
          "audit_packages",
          packages.adminsOfStarted,
          ["lee", "admin", "reader"],
          "the Admin's package of the requester's case",
        ],
      ];
      for (const [table, id, readers, what] of rows) {
        const seenBy: Reader[] = [];
        for (const [name, s] of Object.entries(sessions) as [Reader, Session][]) {
          if ((await visibleIds(table, s)).includes(id)) seenBy.push(name);
        }
        expect(seenBy, what).toEqual(readers);
      }
    });

    it("writes a check run as the session's Actor alone, joins it only to a case of its own Project, and shows it to another Organization never", async () => {
      const [mine, other] = fx.B.projects;
      const { session, actorId } = lee();
      const run = rowOf.checkRun(fx.B, mine);
      expect(await as(session).insert("check_runs", rowOf.checkRun(fx.B, mine))).toBe("42501");
      expect(
        await as(fx.B.admin).insert("check_runs", {
          ...rowOf.checkRun(fx.B, mine),
          created_by_actor_id: actorId,
        }),
      ).toBe("42501");
      expect(await as(fx.B.admin).insert("check_runs", run)).toBeNull();
      const join = as(fx.B.admin).updater("check_runs", run.id as string);
      expect(await join("case_id = $2", [other.caseId])).toBe("23514");
      expect(await join("case_id = $2", [mine.caseId])).toBeNull();
      expect(await visibleIds("check_runs", fx.A.admin)).not.toContain(run.id);
    });

    it("shows a removed member none of their own cases", async () => {
      const { memberId, session } = lee();
      const setStatus = (status: string) =>
        as(fx.B.system).query("UPDATE members SET status = $2 WHERE id = $1", [memberId, status]);
      await setStatus("removed");
      try {
        for (const table of ["cases", "case_requirements", "evidence", "records"] as const) {
          expect(
            (await visibleIds(table, session)).filter(
              (id) => fx.rows.find((r) => r.id === id)?.projectId !== null,
            ),
            table,
          ).toEqual([]);
        }
      } finally {
        await setStatus("active");
      }
    });

    it("lets only its creator and holders of read_all read a project record or document no case names", async () => {
      const { session, loose } = lee();
      const viewer = await memberWith(["project.read"]);
      for (const [table, id] of [
        ["records", loose.recordId],
        ["documents", loose.documentId],
      ] as const) {
        expect(await visibleIds(table, session), table).toContain(id);
        expect(await visibleIds(table, fx.B.admin), table).toContain(id);
        expect(await visibleIds(table, reader), table).toContain(id);
        expect(await visibleIds(table, viewer), table).not.toContain(id);
      }
    });

    it("finds every Project of read_all among the visible ones, which lets read_all stand alone in a policy", async () => {
      const holder = () => memberWith(["project.read", "project.cases.read_all"]);
      const system = as(fx.B.system);
      const removed = await holder();
      await system.query("UPDATE members SET status = 'removed' WHERE id = $1", [removed.memberId]);
      const disabled = await holder();
      await ownerWrite("actors", "UPDATE actors SET disabled_at = now() WHERE id = $1", [
        disabled.actorId,
      ]);
      const revoked = await holder();
      await ownerWrite(
        "role_grants",
        "UPDATE role_grants SET revoked_at = now() WHERE member_id = $1",
        [revoked.memberId],
      );
      // One person in both Organizations, bound to each in turn and to the wrong one.
      const inB = await holder();
      const inA = await memberWith(["project.read", "project.cases.read_all"], fx.A, inB.subject);
      for (const s of [
        fx.A.admin,
        fx.B.admin,
        fx.B.system,
        fx.B.limited.session,
        reader,
        removed,
        disabled,
        revoked,
        inB,
        inA,
        { actorId: inA.actorId, organizationId: fx.B.id },
      ]) {
        const [row] = await as(s).rows<{ inside: boolean }>(
          "SELECT permitted_project_ids('project.cases.read_all') <@ visible_project_ids() AS inside",
        );
        expect(row?.inside, JSON.stringify(s)).toBe(true);
      }
    });

    it("finds, for every fixture session, every Project it is permitted anything in among its visible ones (review N4)", async () => {
      // Every permission a policy or function asks of permitted_project_ids, and every one the
      // fixture grants by a Role or to an Actor.
      const asked = [...renderSecurity().matchAll(/permitted_project_ids\('([a-z_.]+)'\)/g)].map(
        (m) => m[1] as string,
      );
      const granted = fx.rows.flatMap((r) =>
        r.table === "roles"
          ? ((r.values.permissions as string[] | undefined) ?? [])
          : r.table === "actor_grants"
            ? [r.values.permission as string]
            : [],
      );
      const permissions = [...new Set([...asked, ...granted])].sort();
      expect(permissions).toContain("project.assignments.manage");
      const sessions = [
        fx.A.admin,
        fx.A.system,
        fx.B.admin,
        fx.B.system,
        fx.B.limited.session,
        { actorId: fx.A.checkActorId, organizationId: fx.A.id },
        { actorId: fx.A.participantActorId, organizationId: fx.A.id },
        { actorId: fx.B.participantActorId, organizationId: fx.B.id },
      ];
      for (const s of sessions) {
        const outside = await as(s).rows<{ permission: string }>(
          `SELECT permission FROM unnest($1::text[]) AS permission
            WHERE NOT (permitted_project_ids(permission) <@ visible_project_ids())`,
          [permissions],
        );
        expect(outside, JSON.stringify(s)).toEqual([]);
      }
    });

    it("lets the participants trigger read the case its starter inserts before their row exists", async () => {
      const { session, actorId, projectId } = lee();
      const [mine] = fx.B.projects;
      const id = uuidv7();
      const participants = await as(session).tx(
        async (c) => {
          await c.query(
            `INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, number, title, started_at, created_by_actor_id)
             VALUES ($1, $2, $3, $4, $5, $6, 90, 'Case 90', now(), $7)`,
            [
              id,
              fx.B.id,
              projectId,
              mine.processId,
              mine.processVersionId,
              lee().started.recordId,
              actorId,
            ],
          );
          return (await c.query("SELECT id FROM case_participants WHERE case_id = $1", [id])).rows;
        },
        { commit: false },
      );
      // The participant takes the id of the row it came from.
      expect(participants).toEqual([{ id }]);
    });

    it("lets only the triggers write a participant", async () => {
      const { session, actorId, other: kit } = lee();
      const row = {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: fx.B.limited.projectId,
        case_id: lee().started.caseId,
        actor_id: kit.session.actorId,
        created_by_actor_id: actorId,
      };
      expect(await as(session).insert("case_participants", row)).toBe("42501");
      // The trigger on cases wrote the starter's own row.
      expect(await as(session).ids("case_participants")).toContain(lee().started.caseId);
    });

    it("shows a stored answer to its caller alone, and the expired ones to the worker", async () => {
      const key = fx.B.inFlightKeyId;
      const lees = as(lee().session);
      expect(await lees.ids("idempotency_keys")).not.toContain(key);
      expect(await as(fx.B.admin).ids("idempotency_keys")).toContain(key);
      const touch = "UPDATE idempotency_keys SET status = status WHERE id = $1";
      expect((await lees.query(touch, [key])).rowCount).toBe(0);
      expect((await lees.query("DELETE FROM idempotency_keys WHERE id = $1", [key])).rowCount).toBe(
        0,
      );
      const worker = await as({ worker: true }).ids("idempotency_keys");
      expect(worker).toContain(fx.B.completedKeyId);
      expect(worker).not.toContain(key);
    });

    it("keeps a read marker its Member's own, on a case they read, and shows it to the System Actor", async () => {
      const { session, actorId, projectId, other: kit } = lee();
      const marker = (caseId: string, actor = actorId) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        case_id: caseId,
        actor_id: actor,
        read_through: new Date(),
        created_by_actor_id: actorId,
      });
      const mine = await as(session).rows<{ id: string }>(
        "SELECT id FROM case_reads WHERE case_id = $1",
        [lee().started.caseId],
      );
      expect(mine).toHaveLength(1);
      // Only `read_through` moves, and nothing is deleted, even of their own.
      const own = [mine[0]?.id];
      const state = (statement: string) => as(session).state(statement, own);
      expect(await state("UPDATE case_reads SET actor_id = actor_id WHERE id = $1")).toBe("42501");
      expect(await state("DELETE FROM case_reads WHERE id = $1")).toBe("42501");
      // Another Member's marker is neither read nor moved.
      const theirs = fx.rows.find(
        (r) => r.table === "case_reads" && r.values.actor_id === kit.session.actorId,
      )?.id as string;
      expect(await as(session).ids("case_reads")).not.toContain(theirs);
      const touch = "UPDATE case_reads SET read_through = now() WHERE id = $1";
      expect((await as(session).query(touch, [theirs])).rowCount).toBe(0);
      expect(
        await as(session).insert("case_reads", marker(lee().asked.caseId, kit.session.actorId)),
      ).toBe("42501");
      // A case they cannot read takes no marker of theirs.
      expect(await as(session).insert("case_reads", marker(kit.caseId))).toBe("23503");
      expect(await as(session).insert("case_reads", marker(lee().asked.caseId))).toBeNull();
      // The send job, as the System Actor, reads it to drop a notice already read.
      expect(await as(fx.B.system).ids("case_reads")).toContain(theirs);
    });

    it("keeps a first open the opener's own to write, read as its case, and never changed", async () => {
      const { session, actorId, projectId, asked, other: kit } = lee();
      const view = (caseId: string, actor = actorId, by = actorId) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        case_id: caseId,
        actor_id: actor,
        assignment_id: asked.assignmentId,
        channel: "web",
        opened_at: new Date(),
        created_by_actor_id: by,
      });
      // Nobody records an open for someone else; the System Actor does, for a participant's link.
      expect(await as(session).insert("case_opens", view(asked.caseId, kit.session.actorId))).toBe(
        "42501",
      );
      // A case they cannot read takes no open of theirs.
      expect(await as(session).insert("case_opens", view(kit.caseId))).toBe("23503");
      const mine = view(asked.caseId);
      expect(await as(session).insert("case_opens", mine)).toBeNull();
      // At most once per person and Assignment.
      expect(await as(session).insert("case_opens", view(asked.caseId))).toBe("23505");
      expect(await as(session).ids("case_opens")).toContain(mine.id);
      expect(
        await as(session).state("UPDATE case_opens SET channel = 'email' WHERE id = $1", [mine.id]),
      ).toBe("42501");
      expect(await as(session).state("DELETE FROM case_opens WHERE id = $1", [mine.id])).toBe(
        "42501",
      );
      const system = fx.B.system;
      const bySystem = view(asked.caseId, kit.session.actorId, system.actorId);
      expect(await as(system).insert("case_opens", bySystem)).toBeNull();
      // A reader of the case who is neither reads it as the case; another Organization never does.
      expect(await as(fx.B.admin).ids("case_opens")).toContain(bySystem.id);
      expect(await as(fx.A.admin).ids("case_opens")).not.toContain(mine.id);
    });

    it("shows when an assignment's notice went out to readers of its case, and nothing else of the notice", async () => {
      const { session, actorId, projectId, asked, other: kit } = lee();
      const system = fx.B.system;
      const noticeId = uuidv7();
      const notice = {
        id: noticeId,
        organization_id: fx.B.id,
        project_id: projectId,
        case_id: asked.caseId,
        assignment_id: asked.assignmentId,
        actor_id: actorId,
        kind: "resent",
        key: `resent:${noticeId}`,
        send_after: new Date(),
        created_by_actor_id: system.actorId,
      };
      expect(await as(system).insert("notifications", notice)).toBeNull();
      // Sending it, as the System Actor's job does, writes the narrow row by trigger.
      expect(
        await as(system).state("UPDATE notifications SET sent_at = now() WHERE id = $1", [
          noticeId,
        ]),
      ).toBeNull();
      // Its reader sees when and how, and only that: the columns are the narrow set.
      const seen = await as(fx.B.admin).rows<Record<string, unknown>>(
        "SELECT * FROM assignment_notices WHERE id = $1",
        [noticeId],
      );
      expect(seen).toHaveLength(1);
      expect(Object.keys(seen[0] ?? {}).sort()).toEqual([
        "assignment_id",
        "case_id",
        "channel",
        "created_at",
        "created_by_actor_id",
        "id",
        "organization_id",
        "project_id",
        "sent_at",
      ]);
      expect(seen[0]).toMatchObject({ assignment_id: asked.assignmentId, channel: "email" });
      // The notice itself stays its recipient's and the System Actor's alone.
      expect(await as(fx.B.admin).ids("notifications")).not.toContain(noticeId);
      // Another Member who does not read the case sees nothing; nobody but the System writes or changes it.
      expect(await as(kit.session).ids("assignment_notices")).not.toContain(noticeId);
      const forged = { ...notice, id: uuidv7(), channel: "email", sent_at: new Date() };
      const { actor_id: _a, kind: _k, key: _key, send_after: _s, ...narrow } = forged;
      expect(
        await as(session).insert("assignment_notices", { ...narrow, created_by_actor_id: actorId }),
      ).toBe("42501");
      expect(
        await as(system).state("UPDATE assignment_notices SET channel = 'teams' WHERE id = $1", [
          noticeId,
        ]),
      ).toBe("42501");
      expect(
        await as(system).state("DELETE FROM assignment_notices WHERE id = $1", [noticeId]),
      ).toBe("42501");
    });

    it("shows an inbox event to the Member it names and the System Actor alone, not to a reader of the case", async () => {
      const inbox = fx.rows.filter(
        (r) =>
          r.table === "events" &&
          r.organizationId === fx.B.id &&
          (r.values.type === "notification.created" || r.values.type === "inbox_state.changed"),
      );
      expect(inbox).toHaveLength(2);
      for (const event of inbox) {
        expect(await visibleIds("events", lee().session)).toContain(event.id);
        expect(await visibleIds("events", fx.B.system)).toContain(event.id);
        // The Admin reads every case of B, but not whose inbox it is.
        expect(await visibleIds("events", fx.B.admin)).not.toContain(event.id);
      }
      expect(await visibleIds("cases", fx.B.admin)).toContain(lee().asked.caseId);
    });

    it("shows a person's own preferences.changed to them and the System Actor alone, not to an administrator", async () => {
      const told = fx.rows.filter(
        (r) =>
          r.table === "events" &&
          r.organizationId === fx.B.id &&
          r.values.type === "preferences.changed",
      );
      expect(told).toHaveLength(1);
      const [event] = told;
      expect(await visibleIds("events", lee().session)).toContain(event?.id);
      expect(await visibleIds("events", fx.B.system)).toContain(event?.id);
      expect(await visibleIds("events", fx.B.admin)).not.toContain(event?.id);
    });

    it("shows a notice to its recipient and the System Actor alone, not to a reader of its case", async () => {
      const notice = fx.rows.find(
        (r) =>
          r.table === "notifications" &&
          r.organizationId === fx.B.id &&
          r.values.actor_id === lee().actorId,
      )?.id as string;
      expect(notice).toBeDefined();
      expect(await visibleIds("notifications", lee().session)).toContain(notice);
      expect(await visibleIds("notifications", fx.B.system)).toContain(notice);
      expect(await visibleIds("notifications", fx.B.admin)).not.toContain(notice);
    });

    it("keeps an inbox state its Member's own, on a case they read or none, and shows it to the System Actor", async () => {
      const { session, actorId, projectId, asked, other: kit } = lee();
      const state = (caseId: string | null, actor = actorId) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: caseId ? projectId : null,
        case_id: caseId,
        group_key: caseId ? `case:${caseId}` : `notice:${uuidv7()}`,
        actor_id: actor,
        read_through: new Date(),
        created_by_actor_id: actorId,
      });
      const mine = await as(session).rows<{ id: string }>(
        "SELECT id FROM inbox_states WHERE case_id = $1",
        [asked.caseId],
      );
      expect(mine).toHaveLength(1);
      // Its marks and snooze change; nothing else does, and nothing is deleted, even of their own.
      const own = [mine[0]?.id];
      const change = (statement: string) => as(session).state(statement, own);
      expect(
        await change(
          "UPDATE inbox_states SET read_through = NULL, done_through = now(), snoozed_until = NULL, snoozed_at = NULL, unsnoozed_at = now(), marked_unread_at = now() WHERE id = $1",
        ),
      ).toBeNull();
      expect(await change("UPDATE inbox_states SET actor_id = actor_id WHERE id = $1")).toBe(
        "42501",
      );
      expect(await change("UPDATE inbox_states SET group_key = group_key WHERE id = $1")).toBe(
        "42501",
      );
      expect(await change("DELETE FROM inbox_states WHERE id = $1")).toBe("42501");
      // Another Member's state is neither read nor changed, and none is made in their name.
      const theirs = fx.rows.find(
        (r) =>
          r.table === "inbox_states" &&
          r.organizationId === fx.B.id &&
          r.values.actor_id !== actorId,
      )?.id as string;
      expect(theirs).toBeDefined();
      expect(await as(session).ids("inbox_states")).not.toContain(theirs);
      const touch = "UPDATE inbox_states SET read_through = now() WHERE id = $1";
      expect((await as(session).query(touch, [theirs])).rowCount).toBe(0);
      expect(
        await as(session).insert("inbox_states", state(asked.caseId, kit.session.actorId)),
      ).toBe("42501");
      // A case they cannot read takes no state of theirs; a notice about no case does.
      expect(
        await as(session).insert("inbox_states", state(fx.B.projects[0]?.caseId as string)),
      ).toBe("23503");
      expect(await as(session).insert("inbox_states", state(null))).toBeNull();
      // The job that ends a snooze, as the System Actor, reads and stamps it.
      expect(await as(fx.B.system).ids("inbox_states")).toEqual(
        expect.arrayContaining([theirs, own[0]]),
      );
      expect((await as(fx.B.system).query(touch, [theirs])).rowCount).toBe(1);
    });

    it("keeps a Follow its Member's own, on a case they read, and shows it to the System Actor", async () => {
      const { session, actorId, projectId, asked, other: kit } = lee();
      const follow = (caseId: string, actor = actorId) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        case_id: caseId,
        actor_id: actor,
        following: true,
        created_by_actor_id: actorId,
      });
      const mine = await as(session).rows<{ id: string }>(
        "SELECT id FROM case_follows WHERE case_id = $1",
        [asked.caseId],
      );
      expect(mine).toHaveLength(1);
      const own = [mine[0]?.id];
      const change = (statement: string) => as(session).state(statement, own);
      expect(await change("UPDATE case_follows SET following = false WHERE id = $1")).toBeNull();
      expect(await change("UPDATE case_follows SET case_id = case_id WHERE id = $1")).toBe("42501");
      expect(await change("DELETE FROM case_follows WHERE id = $1")).toBe("42501");
      const theirs = fx.rows.find(
        (r) =>
          r.table === "case_follows" &&
          r.organizationId === fx.B.id &&
          r.values.actor_id !== actorId,
      )?.id as string;
      expect(theirs).toBeDefined();
      expect(await as(session).ids("case_follows")).not.toContain(theirs);
      expect(
        await as(session).insert("case_follows", follow(asked.caseId, kit.session.actorId)),
      ).toBe("42501");
      expect(
        await as(session).insert("case_follows", follow(fx.B.projects[0]?.caseId as string)),
      ).toBe("23503");
      expect(await as(fx.B.system).ids("case_follows")).toContain(theirs);
    });

    it("keeps how a Member hears of notices their own, changed in its mode alone, and shows it to the System Actor", async () => {
      const { session, actorId, other: kit } = lee();
      const choice = (kind: string, actor = actorId) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        actor_id: actor,
        kind,
        mode: "daily",
        created_by_actor_id: actorId,
      });
      const mine = await as(session).rows<{ id: string }>(
        "SELECT id FROM notification_preferences WHERE actor_id = $1",
        [actorId],
      );
      expect(mine).toHaveLength(1);
      const own = [mine[0]?.id];
      const state = (statement: string) => as(session).state(statement, own);
      // Only its mode changes, and nothing is deleted, even of their own.
      expect(
        await state("UPDATE notification_preferences SET mode = 'immediate' WHERE id = $1"),
      ).toBeNull();
      expect(
        await state("UPDATE notification_preferences SET kind = 'mentioned' WHERE id = $1"),
      ).toBe("42501");
      expect(await state("DELETE FROM notification_preferences WHERE id = $1")).toBe("42501");
      // They add one for another kind, and none in another Member's name.
      expect(await as(session).insert("notification_preferences", choice("mentioned"))).toBeNull();
      // A decision or a comment on a case they follow is a kind they may choose too.
      expect(await as(session).insert("notification_preferences", choice("decided"))).toBeNull();
      expect(await as(session).insert("notification_preferences", choice("commented"))).toBeNull();
      expect(
        await as(session).insert(
          "notification_preferences",
          choice("mentioned", kit.session.actorId),
        ),
      ).toBe("42501");
      // Nor a kind that is always sent at once.
      expect(await as(session).insert("notification_preferences", choice("assigned"))).toBe(
        "23514",
      );
      // The administrator's is neither read nor changed by them.
      const theirs = fx.rows.find(
        (r) =>
          r.table === "notification_preferences" &&
          r.organizationId === fx.B.id &&
          r.values.actor_id !== actorId,
      )?.id as string;
      expect(theirs).toBeDefined();
      expect(await as(session).ids("notification_preferences")).not.toContain(theirs);
      const touch = "UPDATE notification_preferences SET mode = 'off' WHERE id = $1";
      expect((await as(session).query(touch, [theirs])).rowCount).toBe(0);
      // The System Actor, which records notices and sends the summary, reads every Member's.
      expect(await as(fx.B.system).ids("notification_preferences")).toEqual(
        expect.arrayContaining([theirs, own[0]]),
      );
    });

    it("keeps an allowance of Check runs its Actor's own, which no one else reads, takes from, or writes for them (service C-2)", async () => {
      const { session, actorId, other: kit } = lee();
      const allowance = (actor: string) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        actor_id: actor,
        kind: "return",
        tokens: 120,
        refilled_at: new Date(),
        created_by_actor_id: actor,
      });
      expect(await as(session).insert("check_run_allowances", allowance(actorId))).toBeNull();
      expect(await as(session).insert("check_run_allowances", allowance(kit.session.actorId))).toBe(
        "42501",
      );
      const theirs = fx.rows.find(
        (r) => r.table === "check_run_allowances" && r.organizationId === fx.B.id,
      )?.id as string;
      expect(theirs).toBeDefined();
      expect(await as(session).ids("check_run_allowances")).not.toContain(theirs);
      expect(await as(fx.B.system).ids("check_run_allowances")).not.toContain(theirs);
      const take = "UPDATE check_run_allowances SET tokens = 0 WHERE id = $1";
      expect((await as(session).query(take, [theirs])).rowCount).toBe(0);
    });

    it("keeps a reader's display of a list their own, and reads and pins a shared View's tab with write access (wave 6)", async () => {
      const { session, actorId, projectId, other: kit } = lee();
      const preference = (actor: string, key = "builtin:active") => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        actor_id: actor,
        view_key: key,
        display: { group: "stage" },
        created_by_actor_id: actorId,
      });
      expect(await as(session).insert("view_preferences", preference(actorId))).toBeNull();
      expect(await as(session).insert("view_preferences", preference(kit.session.actorId))).toBe(
        "42501",
      );
      // The Admin's own display is neither read nor changed by them.
      const theirs = fx.rows.find(
        (r) => r.table === "view_preferences" && r.organizationId === fx.B.id,
      )?.id as string;
      expect(theirs).toBeDefined();
      expect(await as(session).ids("view_preferences")).not.toContain(theirs);
      const touch = "UPDATE view_preferences SET display = '{}' WHERE id = $1";
      expect((await as(session).query(touch, [theirs])).rowCount).toBe(0);
      expect(
        await as(session).state(
          "UPDATE view_preferences SET view_key = 'builtin:x' WHERE actor_id = $1",
          [actorId],
        ),
      ).toBe("42501");
      // A shared View's tab is read with it, and one is pinned with write access, of a shared View alone.
      const tab = fx.rows.find((r) => r.table === "view_tabs" && r.organizationId === fx.B.id);
      expect(await as(session).ids("view_tabs")).toContain(tab?.id);
      const pin = (viewId: string) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        view_id: viewId,
        source: "record",
        record_id: lee().started.recordId,
        created_by_actor_id: actorId,
      });
      expect(await as(session).insert("view_tabs", pin(fx.B.projects[0].sharedViewId))).toBeNull();
      // Another's private View is not found by the tab's owner scope, before any policy is read.
      expect(await as(session).insert("view_tabs", pin(fx.B.projects[0].ownViewId))).toBe("23503");
    });

    it("keeps a reader's favorite and subscribed Views their own, the System Actor reading every subscription (wave 6)", async () => {
      const { session, actorId, projectId, other: kit } = lee();
      const viewId = fx.B.projects[0].sharedViewId;
      const row = (actor: string) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        actor_id: actor,
        view_id: viewId,
        created_by_actor_id: actorId,
      });
      for (const table of ["view_favorites", "view_subscriptions"] as const) {
        expect(await as(session).insert(table, row(actorId))).toBeNull();
        expect(await as(session).insert(table, row(kit.session.actorId))).toBe("42501");
        // The Admin's own is neither read nor removed by them.
        const theirs = fx.rows.find((r) => r.table === table && r.organizationId === fx.B.id)
          ?.id as string;
        expect(theirs).toBeDefined();
        expect(await as(session).ids(table)).not.toContain(theirs);
        const removed = await as(session).query(`DELETE FROM ${table} WHERE id = $1`, [theirs]);
        expect(removed.rowCount).toBe(0);
      }
      // Another's private View is not found by the owner scope, before any policy is read.
      expect(
        await as(session).insert("view_favorites", {
          ...row(actorId),
          view_id: fx.B.projects[0].ownViewId,
        }),
      ).toBe("23503");
      const subscription = fx.rows.find(
        (r) => r.table === "view_subscriptions" && r.organizationId === fx.B.id,
      )?.id;
      expect(await as(fx.B.system).ids("view_subscriptions")).toContain(subscription);
      expect(await as(fx.B.system).ids("view_favorites")).toContain(
        fx.rows.find((r) => r.table === "view_favorites" && r.organizationId === fx.B.id)?.id,
      );
    });

    it("keeps a query run to its runner and to whoever reads every case, never changed (wave 6)", async () => {
      const { session, actorId, projectId, other: kit } = lee();
      const run = (actor: string) => ({
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        actor_id: actor,
        channel: "web",
        why: "kept",
        spec: { measure: "cases" },
        spec_hash: "1".repeat(64),
        as_of: new Date(),
        basis: { permissions: ["project.read"], read: "own" },
        row_ids: [],
        result: { total: 0 },
        result_hash: "1".repeat(64),
        code_version: "test",
        computed_at: new Date(),
        created_by_actor_id: actorId,
      });
      const mine = run(actorId);
      expect(await as(session).insert("query_runs", mine)).toBeNull();
      // No one keeps a run as someone else.
      expect(await as(session).insert("query_runs", run(kit.session.actorId))).toBe("42501");
      // The Admin's run is not read by a Member without read_all; their own is.
      const theirs = fx.rows.find((r) => r.table === "query_runs" && r.organizationId === fx.B.id)
        ?.id as string;
      expect(theirs).toBeDefined();
      const seen = await as(session).ids("query_runs");
      expect(seen).toContain(mine.id);
      expect(seen).not.toContain(theirs);
      // Whoever reads every case of the Project reads both.
      expect(await as(fx.B.admin).ids("query_runs")).toEqual(
        expect.arrayContaining([mine.id, theirs]),
      );
      // Nothing changes a run once kept.
      expect(
        await as(session).state("UPDATE query_runs SET why = 'copied' WHERE id = $1", [mine.id]),
      ).toBe("42501");
    });

    it("lets a Member's time zone change and nothing else of their membership but its standing", async () => {
      const { session } = lee();
      const member = fx.rows.find(
        (r) =>
          r.table === "members" &&
          r.organizationId === fx.B.id &&
          r.values.actor_id === session.actorId,
      )?.id as string;
      const state = (statement: string) => as(session).state(statement, [member]);
      expect(
        await state("UPDATE members SET time_zone = 'Europe/London' WHERE id = $1"),
      ).toBeNull();
      expect(await state("UPDATE members SET email = email WHERE id = $1")).toBe("42501");
    });
  });

  describe("a member's own name (wave 7)", () => {
    it("lets a member rename their own Actor and no one else's", async () => {
      const limited = fx.B.limited;
      const rename = (id: string) =>
        as(limited.session).tx(
          async (c) =>
            (await c.query(`UPDATE actors SET display_name = display_name WHERE id = $1`, [id]))
              .rowCount,
          { commit: false },
        );
      expect(await rename(limited.actorId)).toBe(1);
      expect(await rename(fx.B.limited.other.session.actorId)).toBe(0);
      expect(await rename(fx.B.admin.actorId)).toBe(0);
    });
  });

  describe("exports (wave 7)", () => {
    it("shows a ready export's file to its requester alone, and lets no other auditor change it", async () => {
      // Its requester, and A's Admin, who holds org.audit.read across A but did not ask for it.
      const requester = await memberWith(["org.audit.read"], fx.A);
      const auditor = fx.A.admin;
      const fileId = uuidv7();
      const exportId = uuidv7();
      expect(
        await as(fx.A.system).insert("files", {
          id: fileId,
          organization_id: fx.A.id,
          storage_key: `files/${fileId}`,
          sha256: "a".repeat(64),
          size_bytes: 10,
          content_type: "application/zip",
          original_name: "export.zip",
          channel: "system",
          created_by_actor_id: fx.A.systemActorId,
        }),
      ).toBeNull();
      await ownerWrite(
        "exports",
        `INSERT INTO exports (id, organization_id, kind, filters, as_of, status, file_id, sha256, size_bytes, ready_at, expires_at, created_by_actor_id)
         VALUES ($1, $2, 'organization', '{}', now(), 'ready', $3, $4, 10, now(), now() + interval '7 days', $5)`,
        [exportId, fx.A.id, fileId, "a".repeat(64), requester.actorId],
      );
      // Both read the export; only its requester reads its file.
      expect(await as(requester).ids("exports")).toContain(exportId);
      expect(await as(auditor).ids("exports")).toContain(exportId);
      expect(await as(requester).ids("files")).toContain(fileId);
      expect(await as(auditor).ids("files")).not.toContain(fileId);
      // Another auditor cannot move someone's export on; the System can.
      const moved = await as(auditor).query("UPDATE exports SET status = 'expired' WHERE id = $1", [
        exportId,
      ]);
      expect(moved.rowCount).toBe(0);
      const bySystem = await as(fx.A.system).query(
        "UPDATE exports SET status = 'expired' WHERE id = $1",
        [exportId],
      );
      expect(bySystem.rowCount).toBe(1);
    });

    it("lets anyone ask for a list's export in their own name, never an organization's, read only their own, and the System alone move it on", async () => {
      const member = await memberWith([], fx.A);
      const other = await memberWith([], fx.A);
      const row = (kind: string, by: string) => ({
        id: uuidv7(),
        organization_id: fx.A.id,
        kind,
        filters: {},
        as_of: new Date().toISOString(),
        created_by_actor_id: by,
      });
      const mine = row("case_list", member.actorId);
      expect(await as(member).insert("exports", mine)).toBeNull();
      expect(
        await as(member).insert("exports", row("organization", member.actorId)),
      ).not.toBeNull();
      expect(await as(member).insert("exports", row("record_list", other.actorId))).not.toBeNull();
      expect(await as(member).ids("exports")).toEqual([mine.id]);
      expect(await as(other).ids("exports")).not.toContain(mine.id);
      // The System alone moves a list's export on: neither another member nor its requester,
      // whose session no code needs to change it (second review N6).
      for (const who of [other, member]) {
        const moved = await as(who).query("UPDATE exports SET status = 'building' WHERE id = $1", [
          mine.id,
        ]);
        expect(moved.rowCount).toBe(0);
      }
      const bySystem = await as(fx.A.system).query(
        "UPDATE exports SET status = 'building' WHERE id = $1",
        [mine.id],
      );
      expect(bySystem.rowCount).toBe(1);
    });
  });

  describe("pending uploads", () => {
    const upload = async (s: Session, row: Record<string, unknown>) => {
      const state = await as(s).insert("pending_uploads", row);
      return { id: row.id as string, state };
    };

    it("shows an upload to its creator only", async () => {
      const { actorId } = reader;
      const s = reader;
      const [mine] = fx.B.projects;
      const byMember = { created_by_actor_id: actorId };
      const own = await upload(s, rowOf.pendingUpload(fx.B, mine, byMember));
      const emailed = await upload(s, rowOf.pendingUpload(fx.B, null, byMember));
      expect([own.state, emailed.state]).toEqual([null, null]);
      expect(await visibleIds("pending_uploads", s)).toEqual([]);
      expect((await as(s).ids("pending_uploads")).sort()).toEqual([own.id, emailed.id].sort());
      const byAdmin = (await as(fx.B.admin).ids("pending_uploads")).filter(
        (id) => id === own.id || id === emailed.id,
      );
      expect(byAdmin).toEqual([]);
      expect(
        (
          await as(fx.B.admin).query(
            "UPDATE pending_uploads SET confirmed_at = now() WHERE id = $1",
            [own.id],
          )
        ).rowCount,
      ).toBe(0);
    });

    it("refuses an upload for another creator or into a Project the session cannot see", async () => {
      const { actorId } = reader;
      const s = reader;
      const [mine, other] = fx.B.projects;
      expect((await upload(s, rowOf.pendingUpload(fx.B, mine))).state).toBe("42501");
      expect(
        (
          await upload(
            s,
            rowOf.pendingUpload(fx.B, other, { document_id: null, created_by_actor_id: actorId }),
          )
        ).state,
      ).toBe("42501");
      expect(
        (
          await upload(
            mismatched(),
            rowOf.pendingUpload(fx.B, null, { created_by_actor_id: fx.A.adminActorId }),
          )
        ).state,
      ).toBe("42501");
    });

    it("lets the worker see and delete expired uploads across Organizations, confirmed or not", async () => {
      const [a] = fx.A.projects;
      const [b] = fx.B.projects;
      const expired = { expires_at: inHours(-1) };
      const expiredA = await upload(fx.A.admin, rowOf.pendingUpload(fx.A, a, expired));
      const expiredB = await upload(fx.B.admin, rowOf.pendingUpload(fx.B, null, expired));
      const confirmedB = await upload(fx.B.admin, rowOf.pendingUpload(fx.B, b, expired));
      await as(fx.B.admin).query("UPDATE pending_uploads SET confirmed_at = now() WHERE id = $1", [
        confirmedB.id,
      ]);
      const worker = as({ worker: true });
      const seen = await worker.ids("pending_uploads");
      expect(seen).toEqual(expect.arrayContaining([expiredA.id, expiredB.id, confirmedB.id]));
      expect(seen).not.toContain(a.pendingUploadId);
      const deleted = (
        await worker.query<{ id: string }>(
          "DELETE FROM pending_uploads WHERE expires_at < now() RETURNING id",
        )
      ).rows.map((r) => r.id);
      expect(deleted.sort()).toEqual([expiredA.id, expiredB.id, confirmedB.id].sort());
      expect(
        await as(fx.B.admin).rows("SELECT id FROM pending_uploads WHERE id = $1", [confirmedB.id]),
      ).toHaveLength(0);
    });
  });

  it("lets only the owner delete a View", async () => {
    const { session } = fx.B.limited;
    const id = uuidv7();
    expect(await as(fx.B.admin).insert("views", viewRow(fx.B.adminActorId, true, id))).toBeNull();
    const remove = (s: Session) => as(s).query("DELETE FROM views WHERE id = $1", [id]);
    // The Member sees the shared View but does not own it.
    expect(await as(session).ids("views")).toContain(id);
    expect((await remove(session)).rowCount).toBe(0);
    expect((await remove(fx.B.admin)).rowCount).toBe(1);
    expect(await as(fx.B.admin).rows("SELECT id FROM views WHERE id = $1", [id])).toHaveLength(0);
  });

  it("lets a delegator or whoever manages assignments make and revoke a delegation, and no one else", async () => {
    const { session, actorId, other } = fx.B.limited;
    const kit = other.session.actorId;
    const [mine] = fx.B.projects;
    const row = (from: string, to: string, by: string) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      project_id: mine.id,
      from_actor_id: from,
      to_actor_id: to,
      requirement_kinds: ["review"],
      starts_at: new Date(),
      ends_at: new Date(Date.now() + 86_400_000),
      created_by_actor_id: by,
    });
    const own = row(actorId, kit, actorId);
    expect(await as(session).insert("delegations", own)).toBeNull();
    // Not for another delegator, and not in a Project the session cannot see.
    expect(await as(session).insert("delegations", row(kit, actorId, actorId))).toBe("42501");
    expect(
      await as(session).insert("delegations", {
        ...row(actorId, kit, actorId),
        project_id: fx.B.projects[1].id,
      }),
    ).toBe("42501");
    // Every reader of the Project sees it; the delegate may not revoke it.
    expect(await as(other.session).ids("delegations")).toContain(own.id);
    const revoke = (s: Session) =>
      as(s).query("UPDATE delegations SET revoked_at = now() WHERE id = $1", [own.id]);
    expect((await revoke(other.session)).rowCount).toBe(0);
    const manager = await memberWith([
      "project.read",
      "project.cases.read_all",
      "project.assignments.manage",
    ]);
    expect(await as(manager).insert("delegations", row(kit, actorId, manager.actorId))).toBeNull();
    // A manager never names themselves delegate.
    const toSelf = row(kit, manager.actorId, manager.actorId);
    expect(await as(manager).insert("delegations", toSelf)).toBe("42501");
    expect((await revoke(manager)).rowCount).toBe(1);
  });

  it("lets whoever manages a Project set, change, and turn off its single audit watch, and the System read every one", async () => {
    const [mine, theirs] = fx.B.projects;
    const writer = await memberWith(["project.read", "project.write"]);
    const manager = await memberWith(["project.read", "project.manage"]);
    expect(await as(writer).ids("project_audit_watches")).toEqual([mine.auditWatchId]);
    expect((await as(fx.B.system).ids("project_audit_watches")).sort()).toEqual(
      [mine.auditWatchId, theirs.auditWatchId].sort(),
    );
    // Each write rolled back, so the fixture's watch stays as it was.
    const touched = (session: Session, text: string) =>
      as(session).tx(async (c) => (await c.query(text, [mine.auditWatchId])).rowCount, {
        commit: false,
      });
    const change = "UPDATE project_audit_watches SET starts_cases = true WHERE id = $1";
    const remove = "DELETE FROM project_audit_watches WHERE id = $1";
    expect(await touched(writer, change)).toBe(0);
    expect(await touched(writer, remove)).toBe(0);
    expect(await touched(manager, change)).toBe(1);
    expect(await touched(manager, remove)).toBe(1);
    expect(await touched(fx.B.system, change)).toBe(1);
    expect(
      await as(manager).state(
        "UPDATE project_audit_watches SET project_id = project_id WHERE id = $1",
        [mine.auditWatchId],
      ),
    ).toBe("42501");
    // The watched Process is one of the Project's own.
    expect(
      await as(fx.B.admin).state("UPDATE project_audit_watches SET process_id = $2 WHERE id = $1", [
        mine.auditWatchId,
        theirs.processId,
      ]),
    ).toBe("23514");
    // Not by a writer who does not manage the Project, and not a second watch of one Project.
    const watch = (by: string) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      project_id: mine.id,
      process_id: mine.processId,
      created_by_actor_id: by,
    });
    expect(await as(writer).insert("project_audit_watches", watch(writer.actorId))).toBe("42501");
    expect(await as(manager).insert("project_audit_watches", watch(manager.actorId))).toBe("23505");
  });

  it("lets only the owner change a View and only the author delete a Comment", async () => {
    const { session, actorId } = fx.B.limited;
    const s = as(session);
    const [mine] = fx.B.projects;
    const touched = async (text: string, id: string) => (await s.query(text, [id])).rowCount;
    expect(
      await touched("UPDATE views SET name = 'Renamed' WHERE id = $1", mine.sharedViewId),
    ).toBe(0);
    expect(
      await touched("UPDATE comments SET deleted_at = now() WHERE id = $1", mine.commentId),
    ).toBe(0);
    expect(
      await s.insert("views", {
        ...viewRow(fx.B.adminActorId, false),
        created_by_actor_id: actorId,
      }),
    ).toBe("42501");
  });

  it("lets whoever manages a Project delete another person's Comment in it, as themselves", async () => {
    const [mine] = fx.B.projects;
    const row = rowOf.comment(fx.B, mine);
    expect(await as(fx.B.admin).insert("comments", row)).toBeNull();
    const moderator = await memberWith([
      "project.read",
      "project.cases.read_all",
      "project.manage",
    ]);
    const set = as(moderator).updater("comments", row.id as string);
    const deleteAs = (actorId: string) =>
      set("deleted_at = now(), deleted_by_actor_id = $2", [actorId]);
    expect(await deleteAs(fx.B.adminActorId)).toBe("42501");
    expect(await deleteAs(moderator.actorId)).toBeNull();
    expect(
      await as(fx.B.admin).one("SELECT deleted_by_actor_id FROM comments WHERE id = $1", [row.id]),
    ).toEqual({ deleted_by_actor_id: moderator.actorId });
  });

  it("lets only a Comment's author add a version of it, on the Comment's own case", async () => {
    const [mine] = fx.B.projects;
    const version = (overrides: Record<string, string> = {}) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      project_id: mine.id,
      case_id: mine.caseId,
      comment_id: mine.commentId,
      body: "Edited.",
      created_by_actor_id: fx.B.adminActorId,
      ...overrides,
    });
    const writer = await memberWith(["project.read", "project.cases.read_all", "project.write"]);
    expect(
      await as(writer).insert("comment_versions", version({ created_by_actor_id: writer.actorId })),
    ).toBe("42501");
    // On another case than its Comment's: the owner scope refuses it before the policy does (db C-8).
    const elsewhere = { case_id: fx.B.limited.shared.caseId };
    expect(await as(fx.B.admin).insert("comment_versions", version(elsewhere))).toBe("23514");
    expect(await as(fx.B.admin).insert("comment_versions", version())).toBeNull();
    // Deleted, a Comment takes no more versions.
    const row = rowOf.comment(fx.B, mine);
    expect(await as(fx.B.admin).insert("comments", row)).toBeNull();
    const set = as(fx.B.admin).updater("comments", row.id as string);
    expect(
      await set("deleted_at = now(), deleted_by_actor_id = $2", [fx.B.adminActorId]),
    ).toBeNull();
    expect(
      await as(fx.B.admin).insert("comment_versions", version({ comment_id: row.id as string })),
    ).toBe("42501");
  });

  it("lets a reader of its case resolve a thread's first comment as themselves, never a reply", async () => {
    const [mine] = fx.B.projects;
    const resolution = (overrides: Record<string, unknown> = {}) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      project_id: mine.id,
      case_id: mine.caseId,
      comment_id: mine.commentId,
      resolved: true,
      created_by_actor_id: fx.B.adminActorId,
      ...overrides,
    });
    expect(await as(fx.B.admin).insert("comment_resolutions", resolution())).toBeNull();
    // Recorded as someone else, refused.
    const writer = await memberWith(["project.read", "project.cases.read_all", "project.write"]);
    expect(await as(writer).insert("comment_resolutions", resolution())).toBe("42501");
    expect(
      await as(writer).insert(
        "comment_resolutions",
        resolution({ created_by_actor_id: writer.actorId }),
      ),
    ).toBeNull();
    // On another case than its Comment's: the owner scope refuses it before the policy does (db C-8).
    const elsewhere = { case_id: fx.B.limited.shared.caseId };
    expect(await as(fx.B.admin).insert("comment_resolutions", resolution(elsewhere))).toBe("23514");
    // A reply is no thread's first comment.
    const reply = rowOf.comment(fx.B, mine, { parent_comment_id: mine.commentId });
    expect(await as(fx.B.admin).insert("comments", reply)).toBeNull();
    expect(
      await as(fx.B.admin).insert("comment_resolutions", resolution({ comment_id: reply.id })),
    ).toBe("42501");
  });

  it("lets a page's revision be written only as its writer, on a page they read, and never changed", async () => {
    const [mine, theirs] = fx.B.projects;
    const revision = (overrides: Record<string, unknown> = {}) => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      project_id: mine.id,
      case_id: mine.caseId,
      page_id: mine.pageId,
      number: 2,
      content: { type: "doc", content: [] },
      text_hash: "7".repeat(64),
      previous_hash: "3".repeat(64),
      hash: "8".repeat(64),
      spans: [],
      channel: "web",
      created_by_actor_id: fx.B.adminActorId,
      ...overrides,
    });
    // Not as someone else, not into another case's page, and not as a first revision with a chain.
    expect(
      await as(fx.B.admin).insert(
        "page_revisions",
        revision({ created_by_actor_id: fx.B.limited.actorId }),
      ),
    ).toBe("42501");
    expect(
      await as(fx.B.admin).insert("page_revisions", revision({ page_id: theirs.pageId })),
    ).not.toBeNull();
    expect(await as(fx.B.admin).insert("page_revisions", revision({ number: 1 }))).toBe("23514");
    expect(await as(fx.B.admin).insert("page_revisions", revision())).toBeNull();
    // A reader who does not read the case writes nothing to its page: its owner check finds none.
    const outsider = { ...fx.B.limited.other.session };
    expect(
      await as(outsider).insert(
        "page_revisions",
        revision({ number: 3, created_by_actor_id: outsider.actorId }),
      ),
    ).not.toBeNull();
    expect(
      await as(fx.B.admin).state("UPDATE page_revisions SET spans = '[]' WHERE id = $1", [
        mine.pageRevisionId,
      ]),
    ).toBe("42501");
  });

  /** A Member of `org` holding `permissions` in its first Project, signing in as `subject`. */
  async function memberWith(
    permissions: string[],
    org: Fixture["A" | "B"] = fx.B,
    subject = uuidv7(),
  ) {
    const actorId = uuidv7();
    const memberId = uuidv7();
    const roleId = uuidv7();
    const system = as(org.system);
    const base = { organization_id: org.id, created_by_actor_id: org.systemActorId };
    for (const [table, row] of [
      ["actors", { id: actorId, kind: "member", display_name: "Val", ...base }],
      [
        "members",
        {
          id: memberId,
          actor_id: actorId,
          email: `${actorId}@${org.slug}.example`,
          idp_issuer: "https://idp.example",
          idp_subject: subject,
          status: "active",
          ...base,
        },
      ],
      ["roles", { id: roleId, name: `Role ${roleId}`, permissions, ...base }],
      [
        "role_grants",
        {
          id: uuidv7(),
          member_id: memberId,
          role_id: roleId,
          project_id: org.projects[0].id,
          ...base,
        },
      ],
    ] as const) {
      expect(await system.insert(table, row), table).toBeNull();
    }
    return { actorId, organizationId: org.id, memberId, subject };
  }

  const viewRow = (ownerActorId: string, isShared: boolean, id = uuidv7()) => ({
    id,
    organization_id: fx.B.id,
    project_id: fx.B.projects[0].id,
    name: "Waiting on me",
    target: "cases",
    definition: {},
    definition_schema_version: 1,
    owner_actor_id: ownerActorId,
    is_shared: isShared,
    created_by_actor_id: ownerActorId,
  });

  it("lets a Viewer keep private Views but not share one", async () => {
    const viewer = await memberWith(["project.read"]);
    const s = as(viewer);
    const id = uuidv7();
    expect(await s.insert("views", viewRow(viewer.actorId, false, id))).toBeNull();
    expect((await s.query("UPDATE views SET name = 'Renamed' WHERE id = $1", [id])).rowCount).toBe(
      1,
    );
    expect(await s.state("UPDATE views SET is_shared = true WHERE id = $1", [id])).toBe("42501");
    expect(await s.insert("views", viewRow(viewer.actorId, true))).toBe("42501");
    expect((await s.query("DELETE FROM views WHERE id = $1", [id])).rowCount).toBe(1);
  });

  it("lets whoever manages the Project's definitions change and delete another Member's shared View", async () => {
    const { limited } = fx.B;
    const id = uuidv7();
    expect(
      await as(limited.session).insert("views", viewRow(limited.actorId, true, id)),
    ).toBeNull();
    const rename = (s: Session) =>
      as(s).query("UPDATE views SET name = 'Renamed' WHERE id = $1", [id]);
    const remove = (s: Session) => as(s).query("DELETE FROM views WHERE id = $1", [id]);
    // A Member who can write but neither owns it nor manages definitions changes nothing.
    const writer = await memberWith(["project.read", "project.write"]);
    expect((await rename(writer)).rowCount).toBe(0);
    expect((await remove(writer)).rowCount).toBe(0);
    const manager = await memberWith(["project.read", "project.definitions.manage"]);
    expect((await rename(manager)).rowCount).toBe(1);
    // It stays shared: making another Member's View private is theirs to do.
    expect(await as(manager).state("UPDATE views SET is_shared = false WHERE id = $1", [id])).toBe(
      "42501",
    );
    expect((await remove(manager)).rowCount).toBe(1);
  });
});
