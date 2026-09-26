import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tableGrants, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import { expectedVisible, type Fixture } from "./testing/fixture.ts";
import { rows, type Session, sqlState, withRole } from "./testing/session.ts";

const APP = "ofrecord_app";

describe.skipIf(!databaseUrl())("row-level security", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  const fixtureIds = (table: string) =>
    new Set(fx.rows.filter((r) => r.table === table).map((r) => r.id));

  async function visibleIds(table: string, session: Session, c: Client = client) {
    const ids = fixtureIds(table);
    const seen = await rows<{ id: string }>(c, APP, session, `SELECT id FROM "${table}"`);
    return seen
      .map((r) => r.id)
      .filter((id) => ids.has(id))
      .sort();
  }

  const expectedIds = (
    table: (typeof tableNames)[number],
    s: { actorId: string; organizationId: string; visibleProjectIds: string[]; worker?: boolean },
  ) =>
    expectedVisible(fx.rows, table, s, tableGrants[table].policy)
      .map((r) => r.id)
      .sort();

  describe.each(tableNames)("%s", (table) => {
    it("shows A's Admin every A row and nothing of B", async () => {
      const s = {
        actorId: fx.A.adminActorId,
        organizationId: fx.A.id,
        visibleProjectIds: fx.A.projects.map((p) => p.id),
      };
      const seen = await visibleIds(table, s);
      expect(seen).toEqual(expectedIds(table, s));
      expect(seen.length, `A rows of ${table}`).toBeGreaterThan(0);
      expect(
        fx.rows
          .filter((r) => r.table === table && r.organizationId === fx.B.id)
          .some((r) => seen.includes(r.id)),
      ).toBe(false);
    });

    it("shows B's Project-only Member the granted Project and Organization-level rows only", async () => {
      const limited = fx.B.limited as NonNullable<Fixture["B"]["limited"]>;
      const s = {
        actorId: limited.actorId,
        organizationId: fx.B.id,
        visibleProjectIds: [limited.projectId],
      };
      expect(await visibleIds(table, s)).toEqual(expectedIds(table, s));
    });

    it("shows nothing when the settings were reset on a reused connection", async () => {
      expect(await visibleIds(table, {})).toEqual([]);
    });

    it("shows nothing on a connection that never set the settings", async () => {
      const fresh = new Client({ connectionString: databaseUrl() });
      await fresh.connect();
      try {
        await fresh.query(`SET ROLE ${APP}`);
        const r = await fresh.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}"`);
        expect(Number(r.rows[0]?.n)).toBe(0);
      } finally {
        await fresh.end();
      }
    });
  });

  it("shows the system Actor every row of its Organization and nothing of another", async () => {
    const s = {
      actorId: fx.A.systemActorId,
      organizationId: fx.A.id,
      visibleProjectIds: fx.A.projects.map((p) => p.id),
    };
    for (const table of tableNames) {
      if (table === "views" || table === "files") continue;
      const seen = await visibleIds(table, s);
      expect(seen, table).toEqual(expectedIds(table, s));
      expect(
        fx.rows
          .filter((r) => r.table === table && r.organizationId === fx.B.id)
          .some((r) => seen.includes(r.id)),
        table,
      ).toBe(false);
    }
  });

  it("shows a mismatched Actor and Organization pair nothing, and lets it write nothing", async () => {
    const s = { actorId: fx.A.adminActorId, organizationId: fx.B.id };
    for (const table of tableNames) {
      if (table === "organizations" || table === "actors") continue;
      expect(await visibleIds(table, s), table).toEqual([]);
    }
    // The two raw-keyed tables expose only identity: the Organization row and Actor display names.
    expect(await visibleIds("organizations", s)).toEqual([fx.B.id]);
    expect(
      await sqlState(client, APP, s, "UPDATE organizations SET name = 'x' WHERE id = $1", [
        fx.B.id,
      ]).then(() => null),
    ).toBeNull();
    expect(
      await rows<{ name: string }>(
        client,
        APP,
        { actorId: fx.B.adminActorId, organizationId: fx.B.id },
        "SELECT name FROM organizations WHERE id = $1",
        [fx.B.id],
      ),
    ).toEqual([{ name: `Org ${fx.B.slug}` }]);
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO role_grants (id, organization_id, member_id, role_id, created_by_actor_id) VALUES ($1, $2, $3, $4, $5)",
        [uuidv7(), fx.B.id, fx.B.adminMemberId, fx.B.adminRoleId, fx.B.adminActorId],
      ),
    ).toBe("42501");
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id) VALUES ($1, $2, 'member', 'Intruder', $1)",
        [uuidv7(), fx.B.id],
      ),
    ).toBe("42501");
  });

  it("shows a disabled Actor nothing", async () => {
    const limited = fx.B.limited as NonNullable<Fixture["B"]["limited"]>;
    const s = { actorId: limited.actorId, organizationId: fx.B.id };
    await withRole(client, APP, { actorId: fx.B.adminActorId, organizationId: fx.B.id }, (c) =>
      c.query("UPDATE actors SET disabled_at = now() WHERE id = $1", [limited.actorId]),
    );
    try {
      expect(await visibleIds("cases", s)).toEqual([]);
      expect(await visibleIds("members", s)).toEqual([]);
    } finally {
      await withRole(client, APP, { actorId: fx.B.adminActorId, organizationId: fx.B.id }, (c) =>
        c.query("UPDATE actors SET disabled_at = NULL WHERE id = $1", [limited.actorId]),
      );
    }
  });

  it("resolves an Organization by slug before a session exists, and nothing else", async () => {
    const seen = await rows<{ id: string; slug: string }>(
      client,
      APP,
      { organizationSlug: fx.A.slug },
      "SELECT id, slug FROM organizations",
    );
    expect(seen).toEqual([{ id: fx.A.id, slug: fx.A.slug }]);
    expect(await visibleIds("members", { organizationSlug: fx.A.slug })).toEqual([]);
    expect(await visibleIds("projects", { organizationSlug: fx.A.slug })).toEqual([]);
  });

  it("lets a sign-in find one Member by its identity provider claims, and nothing else", async () => {
    const s = {
      organizationId: fx.A.id,
      idpIssuer: "https://idp.example",
      idpSubject: `ada-${fx.A.slug}`,
    };
    expect(await visibleIds("members", s)).toEqual([fx.A.adminMemberId]);
    for (const table of tableNames) {
      if (table === "members" || table === "organizations" || table === "actors") continue;
      expect(await visibleIds(table, s), table).toEqual([]);
    }
    expect(await visibleIds("members", { organizationId: fx.A.id })).toEqual([]);
    // A failed sign-in is still recorded under the Organization's system Actor.
    expect(
      await sqlState(
        client,
        APP,
        { organizationId: fx.A.id },
        "INSERT INTO audit_events (id, organization_id, kind, channel, created_by_actor_id) VALUES ($1, $2, 'sign_in.failed', 'web', $3)",
        [uuidv7(), fx.A.id, fx.A.systemActorId],
      ),
    ).toBeNull();
  });

  it("lets an emailed link be redeemed by its hash alone, and reveals no other link", async () => {
    const p = fx.A.projects[0] as Fixture["A"]["projects"][number];
    expect(await visibleIds("magic_links", { magicLinkHash: p.magicLinkHash })).toEqual([
      p.magicLinkId,
    ]);
    expect(await visibleIds("magic_links", { organizationId: fx.A.id })).toEqual([]);
    expect(await visibleIds("assignments", { magicLinkHash: p.magicLinkHash })).toEqual([]);
  });

  it("shows a Project-only Member its Project's notices and the Organization-level ones", async () => {
    const limited = fx.B.limited as NonNullable<Fixture["B"]["limited"]>;
    const s = { actorId: limited.actorId, organizationId: fx.B.id };
    const [mine, other] = fx.B.projects as [
      Fixture["B"]["projects"][number],
      Fixture["B"]["projects"][number],
    ];
    expect(await visibleIds("notifications", s)).toEqual(
      [mine.notificationId, fx.B.orgNotificationId].sort(),
    );
    expect(await visibleIds("notifications", s)).not.toContain(other.notificationId);
  });

  it("shows a Project-only Member its Project's links only", async () => {
    const limited = fx.B.limited as NonNullable<Fixture["B"]["limited"]>;
    const s = { actorId: limited.actorId, organizationId: fx.B.id };
    const [mine, other] = fx.B.projects as [
      Fixture["B"]["projects"][number],
      Fixture["B"]["projects"][number],
    ];
    expect(await visibleIds("magic_links", s)).toEqual([mine.magicLinkId]);
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', $5)",
        [uuidv7(), fx.B.id, other.id, uuidv7(), limited.actorId, other.assignmentId],
      ),
      // The Assignment is in a Project the Member cannot see, so it is not found.
    ).toBe("23503");
  });

  it("lets the worker see and delete expired links only", async () => {
    const p = fx.A.projects[0] as Fixture["A"]["projects"][number];
    const bound = { actorId: fx.A.adminActorId, organizationId: fx.A.id };
    const expiredId = uuidv7();
    await withRole(client, APP, bound, (c) =>
      c.query(
        "INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $6, $3, $4, $5, now() - interval '1 hour', $4)",
        [expiredId, fx.A.id, uuidv7(), fx.A.adminActorId, p.assignmentId, p.id],
      ),
    );
    const worker = { worker: true };
    const seen = await rows<{ id: string }>(client, APP, worker, "SELECT id FROM magic_links");
    expect(seen.map((r) => r.id)).toContain(expiredId);
    expect(seen.map((r) => r.id)).not.toContain(p.magicLinkId);
    const removed = await withRole(client, APP, worker, async (c) => {
      const r = await c.query<{ id: string }>(
        "DELETE FROM magic_links WHERE expires_at < now() RETURNING id",
      );
      return r.rows.map((x) => x.id);
    });
    expect(removed).toContain(expiredId);
    expect(removed).not.toContain(p.magicLinkId);
    expect(await visibleIds("magic_links", bound)).toEqual(
      fx.rows
        .filter((r) => r.table === "magic_links" && r.organizationId === fx.A.id)
        .map((r) => r.id)
        .sort(),
    );
  });

  it("lets a request find its session by the token hash alone, and nothing else", async () => {
    const s = { sessionTokenHash: fx.A.sessionTokenHash };
    expect(await visibleIds("sessions", s)).toEqual([fx.A.sessionId]);
    for (const table of tableNames) {
      if (table === "sessions") continue;
      expect(await visibleIds(table, s), table).toEqual([]);
    }
    // With no Actor bound, the Organization setting alone shows no session.
    expect(await visibleIds("sessions", { organizationId: fx.A.id })).toEqual([]);
    // A bound session sees its Organization's sessions and cannot forge one for another.
    const bound = { actorId: fx.A.adminActorId, organizationId: fx.A.id };
    expect(await visibleIds("sessions", bound)).toEqual([fx.A.sessionId]);
    expect(
      await sqlState(
        client,
        APP,
        bound,
        "INSERT INTO sessions (id, organization_id, actor_id, member_id, token_hash, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', $3)",
        [uuidv7(), fx.B.id, fx.B.adminActorId, fx.B.adminMemberId, uuidv7()],
      ),
    ).toBe("42501");
  });

  it("lets a worker session read jobs and events across Organizations and nothing else", async () => {
    const s = { worker: true };
    const all = (table: string) => [...fixtureIds(table)].sort();
    expect(await visibleIds("jobs", s)).toEqual(all("jobs"));
    expect(await visibleIds("events", s)).toEqual(all("events"));
    expect(await visibleIds("cases", s)).toEqual([]);
    expect(await visibleIds("audit_events", s)).toEqual([]);
    const job = (fx.B.projects[0] as Fixture["B"]["projects"][number]).openJobId;
    expect(
      await sqlState(client, APP, s, "UPDATE jobs SET locked_at = now() WHERE id = $1", [job]),
    ).toBeNull();
    expect(
      await sqlState(client, APP, s, "UPDATE jobs SET organization_id = $2 WHERE id = $1", [
        job,
        fx.A.id,
      ]),
    ).toBe("23514");
  });

  it("refuses a row that names another Organization's Actor, Record, or File", async () => {
    const s = { actorId: fx.B.adminActorId, organizationId: fx.B.id };
    const b = fx.B.projects[0] as Fixture["B"]["projects"][number];
    const a = fx.A.projects[0] as Fixture["A"]["projects"][number];
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO comments (id, organization_id, project_id, case_id, body, author_actor_id, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 'x', $5, 'web', $6)",
        [uuidv7(), fx.B.id, b.id, b.caseId, fx.A.adminActorId, fx.B.adminActorId],
      ),
    ).toBe("23503");
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO comments (id, organization_id, project_id, case_id, body, author_actor_id, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 'x', $5, 'web', $6)",
        [uuidv7(), fx.B.id, b.id, b.caseId, fx.B.adminActorId, fx.A.adminActorId],
      ),
    ).toBe("23503");
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, source, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 2, $5, 'upload', 'web', $6)",
        [uuidv7(), fx.B.id, b.id, b.documentId, a.fileId, fx.B.adminActorId],
      ),
    ).toBe("23503");
    expect(
      await sqlState(
        client,
        APP,
        s,
        "UPDATE decisions SET superseded_by_history_id = $2 WHERE id = $1",
        [b.decisionId, a.decideHistoryId],
      ),
    ).toBe("23503");
  });

  it("refuses a write into another Organization", async () => {
    const s = { actorId: fx.A.adminActorId, organizationId: fx.A.id };
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO roles (id, organization_id, name, created_by_actor_id) VALUES ($1, $2, 'Intruder', $3)",
        [uuidv7(), fx.B.id, fx.A.adminActorId],
      ),
    ).toBe("42501");
    const p = fx.B.projects[1] as Fixture["B"]["projects"][number];
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, number, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 99, $7)",
        [uuidv7(), fx.B.id, p.id, p.processId, p.processVersionId, p.recordId, fx.A.adminActorId],
      ),
      // The Process it names is not visible, so it is not found before the policy is checked.
    ).toBe("23503");
  });

  it("refuses a row that names a Project of another Organization", async () => {
    const s = { actorId: fx.B.adminActorId, organizationId: fx.B.id };
    const p = fx.B.projects[0] as Fixture["B"]["projects"][number];
    // A visible Project under the wrong Organization passes the policy and fails the composite key.
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, created_by_actor_id) VALUES ($1, $2, $3, 'X', 'Xs', 'x', $4)",
        [uuidv7(), fx.A.id, p.id, fx.B.adminActorId],
      ),
    ).toBe("23503");
    // A Project the session cannot see is refused by the policy.

    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, created_by_actor_id) VALUES ($1, $2, $3, 'X', 'Xs', 'x', $4)",
        [uuidv7(), fx.B.id, fx.A.projects[0]?.id, fx.B.adminActorId],
      ),
    ).toBe("42501");
  });

  it("keeps a Project-only Member out of the other Project's Views and Files", async () => {
    const limited = fx.B.limited as NonNullable<Fixture["B"]["limited"]>;
    const s = { actorId: limited.actorId, organizationId: fx.B.id };
    const other = fx.B.projects[1] as Fixture["B"]["projects"][number];
    const seenViews = await visibleIds("views", s);
    expect(seenViews).not.toContain(other.sharedViewId);
    expect(seenViews).not.toContain(other.ownViewId);
    const mine = fx.B.projects[0] as Fixture["B"]["projects"][number];
    expect(seenViews).toContain(mine.sharedViewId);
    expect(seenViews).not.toContain(mine.ownViewId);
    const seenFiles = await visibleIds("files", s);
    expect(seenFiles).toContain(mine.fileId);
    expect(seenFiles).toContain(mine.renditionFileId);
    expect(seenFiles).not.toContain(other.fileId);
    expect(seenFiles).not.toContain(other.renditionFileId);
  });

  it("lets only the owner change a View and only the author delete a Comment", async () => {
    const limited = fx.B.limited as NonNullable<Fixture["B"]["limited"]>;
    const s = { actorId: limited.actorId, organizationId: fx.B.id };
    const mine = fx.B.projects[0] as Fixture["B"]["projects"][number];
    const touched = (text: string, id: string) =>
      withRole(client, APP, s, async (c) => (await c.query(text, [id])).rowCount);
    expect(
      await touched("UPDATE views SET name = 'Renamed' WHERE id = $1", mine.sharedViewId),
    ).toBe(0);
    expect(
      await touched("UPDATE comments SET deleted_at = now() WHERE id = $1", mine.commentId),
    ).toBe(0);
    expect(
      await sqlState(
        client,
        APP,
        s,
        "INSERT INTO views (id, organization_id, project_id, name, target, definition, definition_schema_version, owner_actor_id, created_by_actor_id) VALUES ($1, $2, $3, 'Theirs', 'cases', '{}', 1, $4, $5)",
        [uuidv7(), fx.B.id, mine.id, fx.B.adminActorId, limited.actorId],
      ),
    ).toBe("42501");
  });
});
