import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableGrants, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import { expectedVisible, type Fixture } from "./testing/fixture.ts";
import { actingAs, type Session } from "./testing/session.ts";

describe.skipIf(!databaseUrl())("row-level security", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  const as = (session: Session) => actingAs(client, session);
  const adminA = () => ({ actorId: fx.A.adminActorId, organizationId: fx.A.id });
  const adminB = () => ({ actorId: fx.B.adminActorId, organizationId: fx.B.id });
  const limitedB = () => ({ actorId: fx.B.limited.actorId, organizationId: fx.B.id });
  const mismatched = () => ({ actorId: fx.A.adminActorId, organizationId: fx.B.id });
  const signIn = () => ({
    organizationId: fx.A.id,
    idpIssuer: "https://idp.example",
    idpSubject: `ada-${fx.A.slug}`,
  });
  const tokenOnly = () => ({ sessionTokenHash: fx.A.sessionTokenHash });

  const fixtureIds = (table: string) =>
    new Set(fx.rows.filter((r) => r.table === table).map((r) => r.id));
  const all = (table: string) => [...fixtureIds(table)].sort();

  async function visibleIds(table: string, session: Session) {
    const ids = fixtureIds(table);
    const seen = await as(session).rows<{ id: string }>(`SELECT id FROM "${table}"`);
    return seen
      .map((r) => r.id)
      .filter((id) => ids.has(id))
      .sort();
  }

  const expectedIds = (
    table: TableName,
    s: { actorId: string; organizationId: string; visibleProjectIds: string[]; worker?: boolean },
  ) =>
    expectedVisible(fx.rows, table, s, tableGrants[table].policy)
      .map((r) => r.id)
      .sort();

  const ofB = (table: string, seen: string[]) =>
    fx.rows
      .filter((r) => r.table === table && r.organizationId === fx.B.id)
      .some((r) => seen.includes(r.id));

  describe.each(tableNames)("%s", (table) => {
    it("shows A's Admin every A row and nothing of B", async () => {
      const s = { ...adminA(), visibleProjectIds: fx.A.projects.map((p) => p.id) };
      const seen = await visibleIds(table, s);
      expect(seen).toEqual(expectedIds(table, s));
      expect(seen.length, `A rows of ${table}`).toBeGreaterThan(0);
      expect(ofB(table, seen)).toBe(false);
    });

    it("shows B's Project-only Member the granted Project and Organization-level rows only", async () => {
      const s = { ...limitedB(), visibleProjectIds: [fx.B.limited.projectId] };
      expect(await visibleIds(table, s)).toEqual(expectedIds(table, s));
    });

    it("shows the system Actor every row of its Organization and nothing of another", async () => {
      const s = {
        actorId: fx.A.systemActorId,
        organizationId: fx.A.id,
        visibleProjectIds: fx.A.projects.map((p) => p.id),
      };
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

  it("shows a mismatched pair only the Organization row, and lets it change nothing", async () => {
    const s = mismatched();
    expect(await visibleIds("organizations", s)).toEqual([fx.B.id]);
    expect(
      await as(s).state("UPDATE organizations SET name = 'x' WHERE id = $1", [fx.B.id]),
    ).toBeNull();
    expect(
      await as(adminB()).rows<{ name: string }>("SELECT name FROM organizations WHERE id = $1", [
        fx.B.id,
      ]),
    ).toEqual([{ name: `Org ${fx.B.slug}` }]);
  });

  it("lets a mismatched pair write nothing", async () => {
    const s = as(mismatched());
    expect(
      await s.state(
        "INSERT INTO role_grants (id, organization_id, member_id, role_id, created_by_actor_id) VALUES ($1, $2, $3, $4, $5)",
        [uuidv7(), fx.B.id, fx.B.adminMemberId, fx.B.adminRoleId, fx.B.adminActorId],
      ),
    ).toBe("42501");
    expect(
      await s.state(
        "INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id) VALUES ($1, $2, 'member', 'Intruder', $1)",
        [uuidv7(), fx.B.id],
      ),
    ).toBe("42501");
  });

  it("shows a disabled Actor nothing", async () => {
    const s = limitedB();
    await as(adminB()).query("UPDATE actors SET disabled_at = now() WHERE id = $1", [s.actorId]);
    try {
      expect(await visibleIds("cases", s)).toEqual([]);
      expect(await visibleIds("members", s)).toEqual([]);
    } finally {
      await as(adminB()).query("UPDATE actors SET disabled_at = NULL WHERE id = $1", [s.actorId]);
    }
  });

  it("resolves an Organization by slug before a session exists, and nothing else", async () => {
    const s = { organizationSlug: fx.A.slug };
    expect(await as(s).rows("SELECT id, slug FROM organizations")).toEqual([
      { id: fx.A.id, slug: fx.A.slug },
    ]);
    expect(await visibleIds("members", s)).toEqual([]);
    expect(await visibleIds("projects", s)).toEqual([]);
  });

  it("lets a sign-in find one Member by its identity provider claims, and nothing else", async () => {
    expect(await visibleIds("members", signIn())).toEqual([fx.A.adminMemberId]);
    expect(await visibleIds("members", { organizationId: fx.A.id })).toEqual([]);
    // A failed sign-in is still recorded under the Organization's system Actor.
    expect(
      await as({ organizationId: fx.A.id }).state(
        "INSERT INTO audit_events (id, organization_id, kind, channel, created_by_actor_id) VALUES ($1, $2, 'sign_in.failed', 'web', $3)",
        [uuidv7(), fx.A.id, fx.A.systemActorId],
      ),
    ).toBeNull();
  });

  it("lets an emailed link be redeemed by its hash alone, and reveals no other link", async () => {
    const [p] = fx.A.projects;
    expect(await visibleIds("magic_links", { magicLinkHash: p.magicLinkHash })).toEqual([
      p.magicLinkId,
    ]);
    expect(await visibleIds("magic_links", { organizationId: fx.A.id })).toEqual([]);
    expect(await visibleIds("assignments", { magicLinkHash: p.magicLinkHash })).toEqual([]);
  });

  it("shows a Project-only Member its Project's notices and the Organization-level ones", async () => {
    const [mine, other] = fx.B.projects;
    const seen = await visibleIds("notifications", limitedB());
    expect(seen).toEqual([mine.notificationId, fx.B.orgNotificationId].sort());
    expect(seen).not.toContain(other.notificationId);
  });

  it("shows a Project-only Member its Project's links only", async () => {
    const s = limitedB();
    const [mine, other] = fx.B.projects;
    expect(await visibleIds("magic_links", s)).toEqual([mine.magicLinkId]);
    expect(
      await as(s).state(
        "INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', $5)",
        [uuidv7(), fx.B.id, other.id, uuidv7(), s.actorId, other.assignmentId],
      ),
      // The Assignment is in a Project the Member cannot see, so it is not found.
    ).toBe("23503");
  });

  it("lets the worker see and delete expired links only", async () => {
    const [p] = fx.A.projects;
    const expiredId = uuidv7();
    await as(adminA()).query(
      "INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id) VALUES ($1, $2, $6, $3, $4, $5, now() - interval '1 hour', $4)",
      [expiredId, fx.A.id, uuidv7(), fx.A.adminActorId, p.assignmentId, p.id],
    );
    const worker = as({ worker: true });
    const seen = (await worker.rows<{ id: string }>("SELECT id FROM magic_links")).map((r) => r.id);
    expect(seen).toContain(expiredId);
    expect(seen).not.toContain(p.magicLinkId);
    const removed = (
      await worker.query<{ id: string }>(
        "DELETE FROM magic_links WHERE expires_at < now() RETURNING id",
      )
    ).rows.map((x) => x.id);
    expect(removed).toContain(expiredId);
    expect(removed).not.toContain(p.magicLinkId);
    expect(await visibleIds("magic_links", adminA())).toEqual(
      fx.rows
        .filter((r) => r.table === "magic_links" && r.organizationId === fx.A.id)
        .map((r) => r.id)
        .sort(),
    );
  });

  it("lets a request find its session by the token hash alone, and nothing else", async () => {
    expect(await visibleIds("sessions", tokenOnly())).toEqual([fx.A.sessionId]);
    // With no Actor bound, the Organization setting alone shows no session.
    expect(await visibleIds("sessions", { organizationId: fx.A.id })).toEqual([]);
    // A bound session sees its Organization's sessions and cannot forge one for another.
    expect(await visibleIds("sessions", adminA())).toEqual([fx.A.sessionId]);
    expect(
      await as(adminA()).state(
        "INSERT INTO sessions (id, organization_id, actor_id, member_id, token_hash, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', $3)",
        [uuidv7(), fx.B.id, fx.B.adminActorId, fx.B.adminMemberId, uuidv7()],
      ),
    ).toBe("42501");
  });

  it("lets a worker session read jobs and events across Organizations and nothing else", async () => {
    const s = { worker: true };
    expect(await visibleIds("jobs", s)).toEqual(all("jobs"));
    expect(await visibleIds("events", s)).toEqual(all("events"));
    expect(await visibleIds("cases", s)).toEqual([]);
    expect(await visibleIds("audit_events", s)).toEqual([]);
    const job = fx.B.projects[0].openJobId;
    expect(await as(s).state("UPDATE jobs SET locked_at = now() WHERE id = $1", [job])).toBeNull();
    expect(
      await as(s).state("UPDATE jobs SET organization_id = $2 WHERE id = $1", [job, fx.A.id]),
    ).toBe("23514");
  });

  it("refuses a row that names another Organization's Actor, Record, or File", async () => {
    const s = as(adminB());
    const [b] = fx.B.projects;
    const [a] = fx.A.projects;
    const comment =
      "INSERT INTO comments (id, organization_id, project_id, case_id, body, author_actor_id, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 'x', $5, 'web', $6)";
    expect(
      await s.state(comment, [
        uuidv7(),
        fx.B.id,
        b.id,
        b.caseId,
        fx.A.adminActorId,
        fx.B.adminActorId,
      ]),
    ).toBe("23503");
    expect(
      await s.state(comment, [
        uuidv7(),
        fx.B.id,
        b.id,
        b.caseId,
        fx.B.adminActorId,
        fx.A.adminActorId,
      ]),
    ).toBe("23503");
    expect(
      await s.state(
        "INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, source, channel, created_by_actor_id) VALUES ($1, $2, $3, $4, 2, $5, 'upload', 'web', $6)",
        [uuidv7(), fx.B.id, b.id, b.documentId, a.fileId, fx.B.adminActorId],
      ),
    ).toBe("23503");
    expect(
      await s.state("UPDATE decisions SET superseded_by_history_id = $2 WHERE id = $1", [
        b.decisionId,
        a.decideHistoryId,
      ]),
    ).toBe("23503");
  });

  it("refuses a write into another Organization", async () => {
    const s = as(adminA());
    expect(
      await s.state(
        "INSERT INTO roles (id, organization_id, name, created_by_actor_id) VALUES ($1, $2, 'Intruder', $3)",
        [uuidv7(), fx.B.id, fx.A.adminActorId],
      ),
    ).toBe("42501");
    const [, p] = fx.B.projects;
    expect(
      await s.state(
        "INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, number, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 99, $7)",
        [uuidv7(), fx.B.id, p.id, p.processId, p.processVersionId, p.recordId, fx.A.adminActorId],
      ),
      // The Process it names is not visible, so it is not found before the policy is checked.
    ).toBe("23503");
  });

  it("refuses a row that names a Project of another Organization", async () => {
    const s = as(adminB());
    const object =
      "INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, created_by_actor_id) VALUES ($1, $2, $3, 'X', 'Xs', 'x', $4)";
    // A visible Project under the wrong Organization passes the policy and fails the composite key.
    expect(await s.state(object, [uuidv7(), fx.A.id, fx.B.projects[0].id, fx.B.adminActorId])).toBe(
      "23503",
    );
    // A Project the session cannot see is refused by the policy.
    expect(await s.state(object, [uuidv7(), fx.B.id, fx.A.projects[0].id, fx.B.adminActorId])).toBe(
      "42501",
    );
  });

  it("keeps a Project-only Member out of the other Project's Views and Files", async () => {
    const s = limitedB();
    const [mine, other] = fx.B.projects;
    const seenViews = await visibleIds("views", s);
    expect(seenViews).not.toContain(other.sharedViewId);
    expect(seenViews).not.toContain(other.ownViewId);
    expect(seenViews).toContain(mine.sharedViewId);
    expect(seenViews).not.toContain(mine.ownViewId);
    const seenFiles = await visibleIds("files", s);
    expect(seenFiles).toContain(mine.fileId);
    expect(seenFiles).toContain(mine.renditionFileId);
    expect(seenFiles).not.toContain(other.fileId);
    expect(seenFiles).not.toContain(other.renditionFileId);
  });

  it("shows a Project-only Member its Project's Audit packages and their Files only", async () => {
    const s = limitedB();
    const [mine, other] = fx.B.projects;
    expect(await visibleIds("audit_packages", s)).toEqual([mine.auditPackageId]);
    const files = await visibleIds("files", s);
    // Created by the Admin and named by no Version or Rendition: visible through the package alone.
    expect(files).toContain(mine.auditPackageFileId);
    expect(files).not.toContain(other.auditPackageFileId);
    expect(
      await as(s).state(
        "INSERT INTO audit_packages (id, organization_id, project_id, case_id, as_of, formats, generated_by_actor_id, created_by_actor_id) VALUES ($1, $2, $3, $4, now(), '{json}', $5, $5)",
        [uuidv7(), fx.B.id, other.id, other.caseId, s.actorId],
      ),
      // The Case is in a Project the Member cannot see, so it is not found.
    ).toBe("23503");
  });

  describe("pending uploads", () => {
    const insertUpload = (
      s: Session,
      row: { projectId: string | null; documentId: string | null; creator: string },
      expiresIn = "1 hour",
    ) => {
      const id = uuidv7();
      return as(s)
        .state(
          `INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, 'application/pdf', 12, now() + interval '${expiresIn}', $6)`,
          [id, s.organizationId, row.projectId, row.documentId, `uploads/${id}`, row.creator],
        )
        .then((state) => ({ id, state }));
    };

    it("shows an upload to its creator only", async () => {
      const s = limitedB();
      const [mine] = fx.B.projects;
      const own = await insertUpload(s, {
        projectId: mine.id,
        documentId: mine.documentId,
        creator: s.actorId,
      });
      const emailed = await insertUpload(s, {
        projectId: null,
        documentId: null,
        creator: s.actorId,
      });
      expect([own.state, emailed.state]).toEqual([null, null]);
      expect(await visibleIds("pending_uploads", s)).toEqual([]);
      const seen = (await as(s).rows<{ id: string }>("SELECT id FROM pending_uploads")).map(
        (r) => r.id,
      );
      expect(seen.sort()).toEqual([own.id, emailed.id].sort());
      const byAdmin = (await as(adminB()).rows<{ id: string }>("SELECT id FROM pending_uploads"))
        .map((r) => r.id)
        .filter((id) => id === own.id || id === emailed.id);
      expect(byAdmin).toEqual([]);
      expect(
        (
          await as(adminB()).query(
            "UPDATE pending_uploads SET confirmed_at = now() WHERE id = $1",
            [own.id],
          )
        ).rowCount,
      ).toBe(0);
    });

    it("refuses an upload for another creator or into a Project the session cannot see", async () => {
      const s = limitedB();
      const [mine, other] = fx.B.projects;
      expect(
        (
          await insertUpload(s, {
            projectId: mine.id,
            documentId: mine.documentId,
            creator: fx.B.adminActorId,
          })
        ).state,
      ).toBe("42501");
      expect(
        (await insertUpload(s, { projectId: other.id, documentId: null, creator: s.actorId }))
          .state,
      ).toBe("42501");
      expect(
        (
          await insertUpload(mismatched(), {
            projectId: null,
            documentId: null,
            creator: fx.A.adminActorId,
          })
        ).state,
      ).toBe("42501");
    });

    it("lets the worker see and delete expired uploads across Organizations, confirmed or not", async () => {
      const [a] = fx.A.projects;
      const [b] = fx.B.projects;
      const expiredA = await insertUpload(
        adminA(),
        { projectId: a.id, documentId: a.documentId, creator: fx.A.adminActorId },
        "-1 hour",
      );
      const expiredB = await insertUpload(
        adminB(),
        { projectId: null, documentId: null, creator: fx.B.adminActorId },
        "-1 hour",
      );
      const confirmedB = await insertUpload(
        adminB(),
        { projectId: b.id, documentId: b.documentId, creator: fx.B.adminActorId },
        "-1 hour",
      );
      await as(adminB()).query("UPDATE pending_uploads SET confirmed_at = now() WHERE id = $1", [
        confirmedB.id,
      ]);
      const worker = as({ worker: true });
      const seen = (await worker.rows<{ id: string }>("SELECT id FROM pending_uploads")).map(
        (r) => r.id,
      );
      expect(seen).toEqual(expect.arrayContaining([expiredA.id, expiredB.id, confirmedB.id]));
      expect(seen).not.toContain(a.pendingUploadId);
      const deleted = (
        await worker.query<{ id: string }>(
          "DELETE FROM pending_uploads WHERE expires_at < now() RETURNING id",
        )
      ).rows.map((r) => r.id);
      expect(deleted.sort()).toEqual([expiredA.id, expiredB.id, confirmedB.id].sort());
      expect(
        await as(adminB()).rows("SELECT id FROM pending_uploads WHERE id = $1", [confirmedB.id]),
      ).toHaveLength(0);
    });
  });

  it("lets only the owner change a View and only the author delete a Comment", async () => {
    const s = as(limitedB());
    const [mine] = fx.B.projects;
    const touched = async (text: string, id: string) => (await s.query(text, [id])).rowCount;
    expect(
      await touched("UPDATE views SET name = 'Renamed' WHERE id = $1", mine.sharedViewId),
    ).toBe(0);
    expect(
      await touched("UPDATE comments SET deleted_at = now() WHERE id = $1", mine.commentId),
    ).toBe(0);
    expect(
      await s.state(
        "INSERT INTO views (id, organization_id, project_id, name, target, definition, definition_schema_version, owner_actor_id, created_by_actor_id) VALUES ($1, $2, $3, 'Theirs', 'cases', '{}', 1, $4, $5)",
        [uuidv7(), fx.B.id, mine.id, fx.B.adminActorId, fx.B.limited.actorId],
      ),
    ).toBe("42501");
  });
});
