import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { builtinRoles } from "../permissions.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  untilWaiting,
} from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("organization operations", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("list-actors names every actor of the organization, the system included, or those asked for", async () => {
    const systemId = h.organization.systemActorId;
    type Actors = {
      items: { id: string; kind: string; display_name: string; disabled_at: string | null }[];
      next_cursor: string | null;
    };
    const all = await h.run<Actors>("list-actors", "requester", {});
    expect(all.items.map((a) => a.id)).toEqual(
      expect.arrayContaining([systemId, h.people.admin.id, h.people.reviewer.id]),
    );
    // In id order, the order the cursor walks.
    const ids = all.items.map((a) => a.id);
    expect(ids).toEqual([...ids].sort());
    const asked = await h.run<Actors>("list-actors", "requester", {
      ids: [systemId, h.people.reviewer.id],
    });
    expect(asked.items).toEqual(
      [
        { id: systemId, kind: "system", display_name: expect.any(String), disabled_at: null },
        {
          id: h.people.reviewer.id,
          kind: "member",
          display_name: "Rowan Reviewer",
          disabled_at: null,
        },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
    const paged = await h.run<Actors>("list-actors", "requester", { limit: 1 });
    expect(paged.items).toHaveLength(1);
    expect(paged.next_cursor).not.toBeNull();
    await expect(h.run("list-actors", "requester", { ids: ["not-an-id"] })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
    await expect(
      h.run("list-actors", "requester", {
        ids: Array.from({ length: 201 }, () => h.people.admin.id),
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("get-meta says what the deployment serves to any member", async () => {
    const meta = await h.run<{
      release: string;
      api_versions: { newest: string; oldest: string; served: unknown[] };
      operations: { name: string; since: string }[];
      features: { mcp_tier4_enabled: boolean; model_decisions: boolean };
      toolsets: { name: string; default: boolean }[];
    }>("get-meta", "requester", {});
    expect(meta.release).toBe("development");
    expect(meta.api_versions).toEqual({
      served: [
        { version: "2026-10-11", breaking: false },
        { version: "2026-10-21", breaking: true },
      ],
      newest: "2026-10-21",
      oldest: "2026-10-11",
    });
    expect(meta.operations.map((o) => o.name)).toContain("get-meta");
    // Every operation arrived in the first API version but those added since, each saying when.
    expect(
      meta.operations
        .filter((o) => o.since !== "2026-10-11")
        .sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual(
      [
        "add-join-domain",
        "apply-import",
        "archive-form",
        "archive-policy",
        "archive-process",
        "cancel-reminder",
        "change-role",
        "check-form",
        "compare-form-versions",
        "compare-process-versions",
        "create-audit-view",
        "create-import",
        "delegate-across-projects",
        "delete-audit-view",
        "discard-import",
        "download-export",
        "duplicate-process",
        "end-other-sessions",
        "export-audit-log",
        "export-cases",
        "export-members",
        "export-organization",
        "export-records",
        "get-export",
        "get-import",
        "get-join-domains",
        "get-member",
        "get-sign-in-settings",
        "get-start-checklist",
        "get-view-reach",
        "invite-members",
        "list-attribute-uses",
        "list-audit-views",
        "list-definition-summaries",
        "list-exports",
        "list-hold-choices",
        "list-imports",
        "list-inbox-reminders",
        "list-inbox-standings",
        "list-my-reminders",
        "list-organization-processes",
        "list-participants",
        "list-project-counts",
        "list-returned",
        "list-thread-resolutions",
        "list-version-drafts",
        "list-work-signals",
        "map-import",
        "mark-case-unread",
        "mark-work-seen",
        "read-upload",
        "remind",
        "remind-me",
        "remove-join-domain",
        "rename-form",
        "rename-policy",
        "rename-process",
        "replay-process",
        "resolve-comment",
        "restore-attribute",
        "restore-draft",
        "restore-form",
        "restore-import",
        "restore-policy",
        "restore-process",
        "review-import",
        "search-cases",
        "search-records",
        "set-access-code",
        "try-process",
        "undo-import",
        "update-audit-view",
        "update-document-type",
        "update-join-role",
        "update-my-preferences",
        "update-my-profile",
        "update-organization",
        "update-records",
        "update-role",
        "verify-join-domain",
      ].map((name) => ({ name, since: "2026-10-21", deprecation: null })),
    );
    expect(typeof meta.features.model_decisions).toBe("boolean");
    // The harness draws no cards in Teams, so there is no app to add (wave 7, SA-5).
    expect(meta.features).toMatchObject({ teams_app_url: null });
    // One MCP toolset per registry group, each naming its operations, and the ones /mcp serves marked.
    expect(meta.toolsets).toContainEqual({
      name: "cases",
      operations: expect.arrayContaining(["decide", "list-cases"]),
      default: true,
    });
    // The default list, pinned once here: a person's own work (quality api R-2, owner 2026-10-28).
    expect(
      meta.toolsets
        .filter((s) => s.default)
        .map((s) => s.name)
        .sort(),
    ).toEqual(["assignments", "cases", "inbox"]);
  });

  it("whoami names the actor, the organization, and the permissions held", async () => {
    const me = await h.run<{
      actor: { id: string; display_name: string };
      organization: { slug: string };
      member: { email: string };
      channel: string;
      permissions: { organization: string[]; projects: Record<string, string[]> };
    }>("whoami", "admin", {});
    expect(me.actor).toEqual({
      id: h.people.admin.id,
      kind: "member",
      display_name: "Avery Admin",
    });
    expect(me.organization.slug).toBe(h.slug);
    expect(me.member.email).toBe("admin@example.com");
    expect(me.channel).toBe("api");
    expect(me.permissions.organization).toEqual([...builtinRoles.Admin].sort());
    const requester = await h.run<{
      permissions: { organization: string[]; projects: Record<string, string[]> };
    }>("whoami", "requester", {});
    expect(requester.permissions.organization).toEqual([]);
    expect(requester.permissions.projects[h.organization.projectId]).toEqual([
      "project.assignments.complete",
      "project.export",
      "project.read",
      "project.write",
    ]);
    // The System is no Member.
    const system = h.organization.systemActorId;
    const asSystem = await h.run<{ member: unknown }>(
      "whoami",
      {
        session: { organizationId: h.organization.organizationId, actorId: system },
        actor: { id: system, kind: "system", displayName: "System" },
        channel: "api",
      },
      {},
    );
    expect(asSystem.member).toBeNull();
  });

  it("lists members, roles, and projects with cursors", async () => {
    const first = await h.run<{ items: { email: string }[]; next_cursor: string | null }>(
      "list-members",
      "requester",
      { limit: 2 },
    );
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).not.toBeNull();
    const second = await h.run<{ items: { email: string }[]; next_cursor: string | null }>(
      "list-members",
      "requester",
      { limit: 2, cursor: first.next_cursor },
    );
    expect(second.items).toHaveLength(2);
    expect(second.next_cursor).toBeNull();
    expect([...first.items, ...second.items].map((m) => m.email).sort()).toEqual([
      "admin@example.com",
      "approver@example.com",
      "requester@example.com",
      "reviewer@example.com",
    ]);
    const roles = await h.run<{ items: { name: string; is_builtin: boolean }[] }>(
      "list-roles",
      "requester",
      {},
    );
    // Requester is the template's Role, which the harness makes for the requester.
    expect(roles.items.map((r) => r.name).sort()).toEqual([
      "Admin",
      "Contributor",
      "Project admin",
      "Requester",
      "Viewer",
    ]);
    const projects = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-projects",
      "requester",
      {},
    );
    expect(projects.items.map((p) => p.slug)).toEqual(["purchasing"]);
    const project = await h.run<{ id: string }>("get-project", "requester", {
      project_id: h.organization.projectId,
    });
    expect(project.id).toBe(h.organization.projectId);
  });

  it("leaves out a project of the organization the caller holds nothing in", async () => {
    const hidden = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
            VALUES (${hidden}, ${h.organization.organizationId}, 'Hidden', 'hidden', ${h.people.admin.id})`,
      ),
    );
    const projects = await h.run<{ items: { id: string }[] }>("list-projects", "requester", {});
    expect(projects.items.map((p) => p.id)).toEqual([h.organization.projectId]);
    await expect(h.run("get-project", "requester", { project_id: hidden })).rejects.toSatisfy(
      isNotFound,
    );
  });

  it("answers not found for a project the caller cannot see and for a bad cursor", async () => {
    const other = await createHarness();
    try {
      await expect(
        h.run("get-project", "admin", { project_id: other.organization.projectId }),
      ).rejects.toSatisfy(isNotFound);
    } finally {
      await other.close();
    }
    await expect(h.run("list-members", "admin", { cursor: "nope" })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
    await expect(h.run("no-such-operation", "admin", {})).rejects.toSatisfy(isNotFound);
    await expect(h.run("get-project", "admin", { project_id: 5 })).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
  });

  it("signs in by claims, and activates an invited member by email once", async () => {
    const signedIn = await h.service.signIn({
      organizationSlug: h.slug,
      claims: { issuer: "https://idp.test", subject: "approver", email: "approver@example.com" },
    });
    expect(signedIn.actor.id).toBe(h.people.approver.id);
    expect(signedIn.session.organizationId).toBe(h.organization.organizationId);

    await h.service.createMember(h.caller("admin").session, {
      email: "New@Example.com",
      displayName: "Nia New",
      grants: [{ roleId: h.organization.roles.Viewer, projectId: null }],
    });
    await expect(
      h.service.signIn({
        organizationSlug: h.slug,
        claims: { issuer: "https://idp.test", subject: "nia" },
      }),
    ).rejects.toSatisfy(isNotFound);
    const activated = await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "nia",
        email: "new@example.com",
        emailVerified: true,
      },
    });
    expect(activated.member.email).toBe("New@Example.com");
    // Two sign-ins that both read the invitation take it once: the first is held after its
    // update, so the second reads the invitation before the first commits.
    const race = async (email: string, subjects: [string, string]) => {
      await h.service.createMember(h.caller("admin").session, {
        email,
        displayName: "Tam Twice",
        grants: [{ roleId: h.organization.roles.Viewer, projectId: null }],
      });
      const fn = `hold_${subjects[0].replaceAll("-", "_")}`;
      await h.db.execute(
        sql.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.idp_subject = '${subjects[0]}' THEN PERFORM pg_sleep(1.5); END IF; RETURN NEW; END $$;
          CREATE TRIGGER ${fn} AFTER UPDATE ON members FOR EACH ROW EXECUTE FUNCTION ${fn}();`),
      );
      const signIn = (subject: string) =>
        h.service
          .signIn({
            organizationSlug: h.slug,
            claims: { issuer: "https://idp.test", subject, email, emailVerified: true },
          })
          .then(
            (signed) => signed.actor.id,
            (e: unknown) => (isServiceError(e, "not_found") ? null : Promise.reject(e)),
          );
      try {
        const first = signIn(subjects[0]);
        await untilWaiting(h, sql`wait_event = 'PgSleep'`);
        return await Promise.all([first, signIn(subjects[1])]);
      } finally {
        await h.db.execute(sql.raw(`DROP TRIGGER ${fn} ON members; DROP FUNCTION ${fn}();`));
      }
    };
    const [tam, tamAgain] = await race("twice@example.com", ["tam", "tam"]);
    expect(tam).not.toBeNull();
    expect(tamAgain).toBe(tam);
    // Two identities with one verified email: exactly one takes the invitation.
    const [sam, other] = await race("shared@example.com", ["sam-a", "sam-b"]);
    expect(sam).not.toBeNull();
    expect(other).toBeNull();
    // Many sign-ins of one invited person at once: whichever read finds the invitation gone, none
    // is refused. Unheld, so the invitation is taken between another sign-in's two reads.
    for (const who of ["ann", "bo", "cy", "di"]) {
      const email = `${who}@example.com`;
      await h.service.createMember(h.caller("admin").session, {
        email,
        displayName: who,
        grants: [{ roleId: h.organization.roles.Viewer, projectId: null }],
      });
      const claims = { issuer: "https://idp.test", subject: who, email, emailVerified: true };
      const all = await Promise.all(
        Array.from({ length: 8 }, () => h.service.signIn({ organizationSlug: h.slug, claims })),
      );
      expect(new Set(all.map((signed) => signed.actor.id)).size).toBe(1);
    }
    // An address the provider does not vouch for takes no invitation.
    await h.service.createMember(h.caller("admin").session, {
      email: "quiet@example.com",
      displayName: "Quinn Quiet",
      grants: [{ roleId: h.organization.roles.Viewer, projectId: null }],
    });
    await expect(
      h.service.signIn({
        organizationSlug: h.slug,
        claims: { issuer: "https://idp.test", subject: "quinn", email: "quiet@example.com" },
      }),
    ).rejects.toSatisfy(isNotFound);
    const again = await h.service.signIn({
      organizationSlug: h.slug,
      claims: { issuer: "https://idp.test", subject: "nia" },
    });
    expect(again.actor.id).toBe(activated.actor.id);
    await expect(
      h.service.signIn({
        organizationSlug: "nope",
        claims: { issuer: "https://idp.test", subject: "x" },
      }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("emails the administrator a new organization invites, from no one", async () => {
    const email = `admin-${h.slug}@acme.example`;
    const acme = await h.service.createOrganization({
      name: "Acme",
      slug: `acme-${h.slug}`,
      admin: { email, displayName: "Avery Admin" },
    });
    // The harness's worker keeps to its own Organization; the new one's invitation needs its own.
    await h.drain(h.service.worker({ id: `acme-${h.slug}`, organizations: [acme.organizationId] }));
    const sent = h.ports.email.sent.filter((m) => m.to.some((t) => t.address === email));
    expect(sent.map((m) => m.subject)).toEqual(["Join Acme on OfRecord"]);
    expect(sent[0]?.text).toContain(`/auth/sign-in?organization=acme-${h.slug}&login_hint=`);
  });

  it("refuses an organization slug its sign-in address could not carry", async () => {
    await expect(
      h.service.createOrganization({
        name: "Acme",
        slug: "Acme_GSA",
        admin: { email: "a@acme.example", displayName: "A" },
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });
});
