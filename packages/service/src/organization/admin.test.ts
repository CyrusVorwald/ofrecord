import { uuidv7 } from "@ofrecord/db/ids";
import { refusals } from "@ofrecord/engine";
import { organizationOnlyText } from "@ofrecord/schemas/permission-text";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import type { CallerContext } from "../registry/definition.ts";
import { rows, withSession } from "../session/index.ts";
import {
  createHarness,
  fails,
  type Harness,
  hasDatabase,
  noticeIdOf,
  type Person,
  roleIds,
  untilWaiting,
} from "../testing/harness.ts";

interface Member {
  id: string;
  actor_id: string;
  email: string;
  display_name: string;
  status: string;
}
interface Grant {
  id: string;
  member_id: string;
  role_id: string;
  project_id: string | null;
  revoked_at: string | null;
}
interface Project {
  id: string;
  name: string;
  slug: string;
  archived_at: string | null;
}
type Page<T> = { items: T[] };

describe.skipIf(!hasDatabase())("organization administration", () => {
  let h: Harness;
  let projectId: string;
  let facilities: string;
  let facilitiesProcess: string;
  let pat: Member;
  const roles: Record<string, string> = {};

  const auditOf = (kind: string, subjectId: string) =>
    h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown>; actor_id: string }>(
        tx,
        sql`SELECT detail, actor_id FROM audit_events WHERE kind = ${kind} AND subject_id = ${subjectId} ORDER BY id`,
      ),
    );
  /** The events about a subject, each Organization-level with an empty payload. */
  const eventsOf = (type: string, subjectId: string) =>
    h.sql("admin", (tx) =>
      rows<{ project_id: string | null; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT project_id, payload FROM events WHERE type = ${type} AND subject_id = ${subjectId} ORDER BY sequence`,
      ),
    );
  // An administration event names whom and which Project it changes, so a reader checks again only
  // what it changes for them (sync.ts); a Project's own is read where the Project is.
  const projectEvent = (id: string, payload: Record<string, unknown> = {}) => ({
    project_id: id,
    payload,
  });
  const settled = async (calls: Promise<{ status: number; body: unknown }>[]) =>
    (await Promise.allSettled(calls)).map((r) =>
      r.status === "fulfilled" ? r.value.status : (r.reason as { code: string }).code,
    );
  const noticesOf = (actorId: string) =>
    h.sql("system", (tx) =>
      rows<{
        kind: string;
        assignment_id: string | null;
        sent_at: Date | null;
        drop_reason: string | null;
      }>(
        tx,
        sql`SELECT kind, assignment_id, sent_at, drop_reason FROM notifications WHERE actor_id = ${actorId} ORDER BY id`,
      ),
    );
  /** The invitation emails sent to a Member, in the order their notices were recorded. */
  const invitationsTo = async (member: Member) => {
    const ids = (
      await h.sql("system", (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM notifications WHERE actor_id = ${member.actor_id} AND kind = 'invited' ORDER BY id`,
        ),
      )
    ).map((n) => n.id);
    return h.ports.email.sent
      .filter((m) => ids.includes(noticeIdOf(m) ?? ""))
      .map((m) => ({ to: m.to.map((t) => t.address), subject: m.subject, text: m.text }));
  };
  const invitationFrom = (by: Person, to: string) => ({
    to: [to],
    subject: `${h.people[by].displayName} invited you to Org ${h.slug}`,
    text: expect.stringContaining(
      `http://localhost:3000/auth/sign-in?${new URLSearchParams({ organization: h.slug, login_hint: to })}\n`,
    ),
  });
  const grantsOf = async (memberId: string) =>
    (await h.run<Page<Grant>>("list-role-grants", "admin", { member_id: memberId })).items;
  const grant = (by: Person, memberId: string, role: string, project: string | null) =>
    h.runFull("grant-role", by, {
      member_id: memberId,
      role_id: roles[role],
      project_id: project,
    });
  const invite = (by: Person, email: string, role: string, project: string | null) =>
    h.run<Member>("invite-member", by, {
      email,
      display_name: "Quinn Quartermaster",
      grants: [{ role_id: roles[role], project_id: project }],
    });
  /** A person signing in with the claims the harness's identity provider gives them. */
  const signIn = (subject: string, email: string) =>
    h.service.signIn({
      organizationSlug: h.slug,
      claims: { issuer: "https://idp.test", subject, email, emailVerified: true },
    });

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    projectId = h.organization.projectId;
    Object.assign(roles, await roleIds(h));
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    // A role that manages a project and reads none of its cases.
    roles.Membership = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Membership", ["project.manage"]),
    );
    // The reviewer administers the Purchasing project.
    await grant("admin", h.people.reviewer.memberId, "Project admin", projectId);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("create-project derives its slug, answers 409 at a taken one, and is for organization administrators", async () => {
    const created = await h.runFull("create-project", "admin", { name: "Facilities and Grounds" });
    expect(created.status).toBe(201);
    const project = created.body as Project;
    expect(project).toMatchObject({
      name: "Facilities and Grounds",
      slug: "facilities-and-grounds",
      archived_at: null,
    });
    facilities = project.id;
    expect((await auditOf("project.created", project.id)).map((a) => a.detail)).toEqual([
      { name: "Facilities and Grounds", slug: "facilities-and-grounds" },
    ]);
    expect(await eventsOf("project.changed", project.id)).toEqual([projectEvent(project.id)]);
    const taken = h.run("create-project", "admin", {
      name: "Facilities",
      slug: "facilities-and-grounds",
    });
    await expect(taken).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
    await expect(taken).rejects.toHaveProperty("details.issues", [
      { path: ["slug"], message: "Another project has the slug facilities-and-grounds." },
    ]);
    expect(await h.run<Project>("create-project", "admin", { name: "2027 budget" })).toMatchObject({
      slug: "project-2027-budget",
    });
    await fails(h.run("create-project", "reviewer", { name: "Mine" }), "not_permitted");
  });

  it("grant-role is for organization administrators, and for project administrators in their project with roles that carry no organization permission", async () => {
    const approver = h.people.approver.memberId;
    const first = await grant("reviewer", approver, "Viewer", projectId);
    expect(first.status).toBe(200);
    const granted = first.body as Grant;
    expect(granted).toMatchObject({
      member_id: approver,
      project_id: projectId,
      revoked_at: null,
      added: true,
    });
    // An identical grant in force is answered as it is, and says this grant added none.
    expect((await grant("reviewer", approver, "Viewer", projectId)).body).toEqual({
      ...granted,
      added: false,
    });
    expect((await auditOf("role.granted", granted.id)).map((a) => a.detail)).toEqual([
      { member_id: approver, role_id: roles.Viewer, project_id: projectId },
    ]);
    expect(await eventsOf("role_grant.changed", granted.id)).toEqual([
      { project_id: null, payload: { actor_id: h.people.approver.id, project_id: projectId } },
    ]);
    await fails(grant("reviewer", approver, "Viewer", facilities), "not_found");
    await fails(grant("reviewer", approver, "Viewer", null), "not_permitted");
    for (const by of ["reviewer", "admin"] as const) {
      await fails(
        grant(by, approver, "Admin", projectId),
        "invalid",
        organizationOnlyText("Admin"),
      );
    }
    await fails(
      grant("approver", h.people.requester.memberId, "Viewer", projectId),
      "not_permitted",
    );
    // A caller who administers nothing is refused before being told how to fix the grant.
    await fails(
      grant("approver", h.people.requester.memberId, "Admin", projectId),
      "not_permitted",
    );
    expect((await grant("admin", approver, "Viewer", facilities)).status).toBe(200);
    // Any member reads the grants: one member's, or those that apply in a project.
    const inFacilities = await h.run<Page<Grant>>("list-role-grants", "requester", {
      project_id: facilities,
    });
    expect(inFacilities.items.map((g) => g.project_id).sort()).toEqual([facilities, null]);
    // A project administrator revokes a grant in their project, never one across the organization.
    expect((await h.runFull("revoke-role", "reviewer", { role_grant_id: granted.id })).status).toBe(
      200,
    );
    const wide = (await grantsOf(h.people.admin.memberId)).find((g) => g.project_id === null);
    await fails(h.run("revoke-role", "reviewer", { role_grant_id: wide?.id }), "not_permitted");
  });

  it("three crossed grants of one grant leave one in force, and two crossed revokes revoke it once", async () => {
    const requester = h.people.requester.memberId;
    const grants = await Promise.all(
      [1, 2, 3].map(() => grant("admin", requester, "Viewer", facilities)),
    );
    expect(new Set(grants.map((g) => (g.body as Grant).id)).size).toBe(1);
    const [only] = grants.map(({ body }) => {
      const { added: _, ...row } = body as Grant & { added: boolean };
      return row;
    });
    const listed = await h.run<Page<Grant>>("list-role-grants", "admin", {
      member_id: requester,
      project_id: facilities,
    });
    expect(listed.items.filter((g) => g.project_id === facilities)).toEqual([only]);
    const revokes = await Promise.all(
      [1, 2].map(() => h.runFull("revoke-role", "admin", { role_grant_id: only?.id })),
    );
    expect(revokes.map((r) => r.status)).toEqual([200, 200]);
    expect(revokes[0]?.body).toEqual(revokes[1]?.body);
    expect(await auditOf("role.revoked", only?.id as string)).toHaveLength(1);
    // One event for the grant and one for the revocation.
    expect(await eventsOf("role_grant.changed", only?.id as string)).toHaveLength(2);
  });

  it("update-role tells the Organization's readers that the Role changed, naming the Role alone, and records it once", async () => {
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const role = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Exporter", ["project.read", "project.export"]),
    );
    await h.run("update-role", "admin", {
      role_id: role,
      permissions: { "project.export": false },
    });
    expect(await eventsOf("role.changed", role)).toEqual([{ project_id: null, payload: {} }]);
    expect((await auditOf("role.updated", role)).map((a) => a.detail)).toEqual([
      {
        role_id: role,
        role_name: "Exporter",
        added: [],
        removed: ["project.export"],
        permissions_before: ["project.read", "project.export"],
        permissions_after: ["project.read"],
      },
    ]);
    // A change that changes nothing tells no one.
    await h.run("update-role", "admin", {
      role_id: role,
      permissions: { "project.export": false },
    });
    expect(await eventsOf("role.changed", role)).toHaveLength(1);
  });

  it("a Role's change is read by every Member of its Organization, and by no outside participant or other Organization", async () => {
    const scope = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const role = await h.sql("admin", (tx) =>
      ensureRole(tx, scope, "Auditor", ["project.read", "project.export"]),
    );
    roles.Auditor = role;
    await grant("admin", h.people.approver.memberId, "Auditor", projectId);
    // An outside participant of the same Organization.
    const [org, admin, outsider] = [h.organization.organizationId, h.people.admin.id, uuidv7()];
    await h.sql("admin", (tx) =>
      tx.execute(sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
          VALUES (${outsider}, ${org}, 'external_participant', 'Olive Outside', ${admin})`),
    );
    // An administrator of another Organization.
    const slug = `roles-${h.slug}`;
    await h.service.createOrganization({
      name: "Elsewhere",
      slug,
      admin: { email: "elsie.where@example.com", displayName: "Elsie Where" },
    });
    const elsewhere = await h.service.signIn({
      organizationSlug: slug,
      claims: {
        issuer: "https://idp.test",
        subject: "elsie-where",
        email: "elsie.where@example.com",
        emailVerified: true,
      },
    });
    await h.run("update-role", "admin", {
      role_id: role,
      permissions: { "project.export": false },
    });
    const readBy = (session: { organizationId: string; actorId: string }) =>
      withSession(h.db, session, (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM events WHERE type = 'role.changed' AND subject_id = ${role}`,
        ),
      );
    const member = (id: string) => ({ organizationId: org, actorId: id });
    expect(await readBy(member(h.people.approver.id))).toHaveLength(1);
    expect(await readBy(member(h.people.requester.id))).toHaveLength(1);
    expect(await readBy(member(outsider))).toEqual([]);
    expect(await readBy(elsewhere.session)).toEqual([]);
  });

  it("a grant crossed with a removal leaves the removed member holding nothing", async () => {
    const rex = await invite("admin", "rex@example.com", "Contributor", projectId);
    const settled = await Promise.allSettled([
      grant("admin", rex.id, "Admin", null),
      h.run("remove-member", "admin", { member_id: rex.id }),
    ]);
    for (const outcome of settled) {
      if (outcome.status === "rejected") expect(isServiceError(outcome.reason)).toBe(true);
    }
    expect(await grantsOf(rex.id)).toEqual([]);
  });

  it("invite-member records the member and its audit entry, and answers 409 for a member's email", async () => {
    const invited = await h.runFull("invite-member", "reviewer", {
      email: "Pat@Example.com",
      display_name: "Pat Planner",
      grants: [{ role_id: roles.Contributor, project_id: projectId }],
    });
    expect(invited.status).toBe(201);
    pat = invited.body as Member;
    expect(pat).toMatchObject({
      email: "Pat@Example.com",
      display_name: "Pat Planner",
      status: "invited",
    });
    expect((await auditOf("member.invited", pat.id)).map((a) => a.detail)).toEqual([
      {
        email: "Pat@Example.com",
        returning: false,
        grants: [{ role_id: roles.Contributor, project_id: projectId }],
        named: true,
      },
    ]);
    expect(await eventsOf("member.changed", pat.id)).toEqual([
      { project_id: null, payload: { actor_id: pat.actor_id } },
    ]);
    await h.drain();
    expect(await invitationsTo(pat)).toEqual([invitationFrom("reviewer", "Pat@Example.com")]);
    // Still invited, Pat is invited again, under a hostile inviter's name that no header carries.
    const restore = await h.updateActor(h.people.admin.id, {
      display_name: "Avery\r\nBcc: someone@example.com",
    });
    try {
      expect((await invite("admin", "pat@example.com", "Viewer", projectId)).id).toBe(pat.id);
      await h.drain();
    } finally {
      await restore();
    }
    expect((await invitationsTo(pat)).map((m) => m.subject)).toEqual([
      `${h.people.reviewer.displayName} invited you to Org ${h.slug}`,
      `AveryBcc: someone@example.com invited you to Org ${h.slug}`,
    ]);
    expect((await grantsOf(pat.id)).map((g) => g.role_id).sort()).toEqual(
      [roles.Contributor, roles.Viewer].sort(),
    );
    await fails(
      invite("admin", "approver@example.com", "Viewer", projectId),
      "conflict",
      `${h.people.approver.displayName} is already a member. Grant them a role instead.`,
    );
    // A project administrator invites into their own project, never across the organization.
    await fails(invite("reviewer", "quinn@example.com", "Contributor", facilities), "not_found");
    await fails(
      invite("reviewer", "quinn@example.com", "Admin", projectId),
      "invalid",
      organizationOnlyText("Admin"),
    );
    await fails(invite("reviewer", "quinn@example.com", "Contributor", null), "not_permitted");
    await fails(invite("approver", "quinn@example.com", "Contributor", projectId), "not_permitted");
    await fails(invite("approver", "quinn@example.com", "Admin", projectId), "not_permitted");
  });

  it("taking an invitation at first sign-in tells the Organization's Members member.changed, once", async () => {
    const invited = await invite("admin", "pat2@example.com", "Contributor", projectId);
    expect(await eventsOf("member.changed", invited.id)).toHaveLength(1);
    expect((await signIn("pat2", "pat2@example.com")).actor.id).toBe(invited.actor_id);
    const taken = { project_id: null, payload: { actor_id: invited.actor_id } };
    expect(await eventsOf("member.changed", invited.id)).toEqual([taken, taken]);
    // Signing in again takes nothing and tells no one.
    await signIn("pat2", "pat2@example.com");
    expect(await eventsOf("member.changed", invited.id)).toHaveLength(2);
  });

  it("crossed first invitations of one email invite one member", async () => {
    const invited = await Promise.allSettled(
      [1, 2, 3, 4].map(() => invite("admin", "Crossed@example.com", "Viewer", projectId)),
    );
    expect(invited.map((r) => r.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    const ids = invited.map((r) => (r.status === "fulfilled" ? r.value.id : null));
    expect(new Set(ids).size).toBe(1);
    const members = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM members WHERE lower(email) = 'crossed@example.com'`),
    );
    expect(members).toHaveLength(1);
  });

  it("remove-member revokes the grants and ends the session, and inviting the email brings the same member back", async () => {
    const signedIn = await signIn("pat", "pat@example.com");
    expect(signedIn.actor.id).toBe(pat.actor_id);
    const browser = await h.service.sessions.create({ signedIn, channel: "web" });
    expect(await h.service.sessions.resolve(browser.token)).not.toBeNull();
    await fails(h.run("remove-member", "reviewer", { member_id: pat.id }), "not_permitted");
    const held = await grantsOf(pat.id);
    const events = (await eventsOf("member.changed", pat.id)).length;
    const removed = await h.run<Member>("remove-member", "admin", { member_id: pat.id });
    expect(removed.status).toBe("removed");
    expect(await h.service.sessions.resolve(browser.token)).toBeNull();
    expect(await grantsOf(pat.id)).toEqual([]);
    expect((await auditOf("member.removed", pat.id)).map((a) => a.detail)).toEqual([
      { revoked_grant_ids: held.map((g) => g.id) },
    ]);
    // Removing again changes nothing.
    expect(await h.run<Member>("remove-member", "admin", { member_id: pat.id })).toEqual(removed);
    expect(await eventsOf("member.changed", pat.id)).toHaveLength(events + 1);
    const back = await h.runFull("invite-member", "admin", {
      email: "pat@example.com",
      display_name: "Pat P",
      grants: [{ role_id: roles.Viewer, project_id: projectId }],
    });
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({
      id: pat.id,
      actor_id: pat.actor_id,
      display_name: "Pat Planner",
      status: "invited",
    });
    expect((await auditOf("member.invited", pat.id)).map((a) => a.detail.returning)).toEqual([
      false,
      false,
      true,
    ]);
    // Brought back, they are invited again.
    await h.drain();
    expect((await invitationsTo(pat)).slice(2)).toEqual([
      invitationFrom("admin", "Pat@Example.com"),
    ]);
    // The next sign-in takes the invitation as the same Actor, with the grant asked for.
    expect((await signIn("pat-again", "pat@example.com")).actor.id).toBe(pat.actor_id);
    expect((await grantsOf(pat.id)).map((g) => g.role_id)).toEqual([roles.Viewer]);
    // The session from before the removal stays ended.
    expect(await h.service.sessions.resolve(browser.token)).toBeNull();
  });

  it("only an organization administrator brings a removed member back, and a removed member is granted nothing", async () => {
    const sam = await invite("admin", "sam@example.com", "Contributor", projectId);
    await h.run("remove-member", "admin", { member_id: sam.id });
    // Removed before it was sent, the invitation is dropped.
    await h.drain();
    expect(await noticesOf(sam.actor_id)).toEqual([
      { kind: "invited", assignment_id: null, sent_at: null, drop_reason: "no_email" },
    ]);
    await fails(invite("reviewer", "sam@example.com", "Contributor", projectId), "not_permitted");
    await fails(
      grant("admin", sam.id, "Viewer", projectId),
      "invalid",
      "That member was removed. Invite them again.",
    );
    const twice = [1, 2].map(() =>
      h.runFull("invite-member", "admin", {
        email: "sam@example.com",
        display_name: "Sam",
        grants: [{ role_id: roles.Viewer, project_id: projectId }],
      }),
    );
    // Both bring Sam back: one Member with the grant once, and two invitations.
    expect(await settled(twice)).toEqual([201, 201]);
    await h.drain();
    expect((await noticesOf(sam.actor_id)).map((n) => n.drop_reason)).toEqual([
      "no_email",
      null,
      null,
    ]);
    expect((await grantsOf(sam.id)).map((g) => g.role_id)).toEqual([roles.Viewer]);
  });

  it("refuses to leave no active member who can manage members", async () => {
    const admin = h.people.admin.memberId;
    const own = (await grantsOf(admin)).find(
      (g) => g.role_id === roles.Admin && g.project_id === null,
    ) as Grant;
    await fails(h.run("revoke-role", "admin", { role_grant_id: own.id }), "last-administrator");
    await fails(h.run("remove-member", "admin", { member_id: admin }), "last-administrator");
    // With a second administrator, a grant of Admin can go; only an organization administrator revokes it.
    const second = (await grant("admin", pat.id, "Admin", null)).body as Grant;
    await fails(h.run("revoke-role", "reviewer", { role_grant_id: second.id }), "not_permitted");
    const revoked = await h.run<Grant>("revoke-role", "admin", { role_grant_id: second.id });
    expect(revoked.revoked_at).not.toBeNull();
    expect(await h.run<Grant>("revoke-role", "admin", { role_grant_id: second.id })).toEqual(
      revoked,
    );
    expect((await auditOf("role.revoked", second.id)).map((a) => a.detail)).toEqual([
      { member_id: pat.id, role_id: roles.Admin, project_id: null },
    ]);
    // Two crossed revokes of the last two administrators: one answers, the other is refused. When
    // the Admin's own goes first and the other starts only after it commits, as on a slow machine,
    // the Admin no longer manages members, and that one is not permitted.
    const third = (await grant("admin", pat.id, "Admin", null)).body as Grant;
    const crossed = [own, third].map((g) =>
      h.runFull("revoke-role", "admin", { role_grant_id: g.id }),
    );
    const answers = await settled(crossed);
    expect(answers).toEqual(
      answers[1] === 200 ? ["refused", 200] : [200, expect.toBeOneOf(["refused", "not_permitted"])],
    );
    if ((await grantsOf(admin)).every((g) => g.id !== own.id)) {
      // The Admin lost theirs: Pat, the administrator left, grants it back.
      const signed = await signIn("pat-again", "pat@example.com");
      await h.run(
        "grant-role",
        { session: signed.session, actor: signed.actor, channel: "api" },
        { member_id: admin, role_id: roles.Admin, project_id: null },
      );
    }
  });

  it("re-projects open cases on a grant, a revocation, and a removal, even by a project administrator who reads none of them", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    await h.run("invite-member", "admin", {
      email: "lee@example.com",
      display_name: "Lee Lead",
      grants: [{ role_id: roles.Membership, project_id: projectId }],
    });
    // Lee signs in before the invitation is sent, and it is still sent.
    const signed = await signIn("lee", "lee@example.com");
    await h.drain();
    expect(
      (await noticesOf(signed.actor.id)).map((n) => `${n.kind}:${n.sent_at !== null}`),
    ).toEqual(["invited:true"]);
    const lee: CallerContext = { session: signed.session, actor: signed.actor, channel: "api" };
    // Lee reads no case, yet granting the Approver role asks Pat on the open approval once the
    // repair runs.
    const approverGrant = await h.run<Grant>("grant-role", lee, {
      member_id: pat.id,
      role_id: roles.Approver,
      project_id: projectId,
    });
    const assigned = async () =>
      (await noticesOf(pat.actor_id)).filter((n) => n.kind === "assigned");
    // A round runs what the last one enqueued: the repair, then each case's rebuild, then a send.
    for (let i = 0; i < 5 && (await assigned()).length === 0; i++) await h.worker.runOnce();
    expect(await assigned()).toEqual([
      { kind: "assigned", assignment_id: expect.any(String), sent_at: null, drop_reason: null },
    ]);
    // Revoked before it was sent, the notice is dropped and never sent.
    await h.run("revoke-role", lee, { role_grant_id: approverGrant.id });
    await h.drain();
    expect(await assigned()).toEqual([
      {
        kind: "assigned",
        assignment_id: expect.any(String),
        sent_at: null,
        drop_reason: "not_eligible",
      },
    ]);
    const detail = await h.run<{
      evaluation: { requirements: { id: string; eligible: string[] }[] };
    }>("get-case", "admin", { project_id: projectId, case_id: at.case.id });
    expect(detail.evaluation.requirements.find((r) => r.id === "approval")?.eligible).toEqual([
      h.people.approver.id,
    ]);
    // A member a requirement names by email loses the assignment the moment they are removed.
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: at.case.id,
      reason: "Pat confirms delivery.",
      requirement: {
        id: "delivery",
        name: "Delivery confirmed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: ["pat@example.com"] },
      },
    });
    const delivery = () =>
      h.sql("admin", (tx) =>
        rows<{ assignee_actor_id: string; status: string }>(
          tx,
          sql`SELECT a.assignee_actor_id, a.status FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE a.case_id = ${at.case.id} AND cr.requirement_id = 'delivery'`,
        ),
      );
    expect(await delivery()).toEqual([{ assignee_actor_id: pat.actor_id, status: "open" }]);
    await h.run("remove-member", "admin", { member_id: pat.id });
    await h.drain();
    expect(await delivery()).toEqual([
      { assignee_actor_id: pat.actor_id, status: "no_longer_needed" },
    ]);
  });

  it("refuses a revoked approver at once, and closes their assignment once the repair runs", async () => {
    const at = await h.purchaseToApproval();
    // Reassigned to the approver, the approval is an assignment of their own.
    await h.run("reassign", "admin", {
      project_id: projectId,
      case_id: at.case.id,
      requirement_id: "approval",
      assignee_actor_ids: [h.people.approver.id],
    });
    const approval = () =>
      h.sql("admin", (tx) =>
        rows<{ status: string }>(
          tx,
          sql`SELECT a.status FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE a.case_id = ${at.case.id} AND cr.requirement_id = 'approval' AND a.assignee_actor_id = ${h.people.approver.id}`,
        ),
      );
    expect(await approval()).toEqual([{ status: "open" }]);
    for (const g of await grantsOf(h.people.approver.memberId))
      if (g.role_id === roles.Approver)
        await h.run("revoke-role", "admin", { role_grant_id: g.id });
    await fails(h.decide("approver", at.case.id, "approval", "Approve"), "not-eligible");
    expect(await approval()).toEqual([{ status: "open" }]);
    // The repair waits out the Undo window (wave 7, SA-1), then runs.
    await h.drain();
    expect(await approval()).toEqual([{ status: "open" }]);
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    expect(await approval()).toEqual([{ status: "no_longer_needed" }]);
    await h.grantRole("approver", "Approver");
  });

  it("an Undo inside the window re-routes nothing and sends nothing (wave 7, SA-1)", async () => {
    const at = await h.purchaseToApproval();
    await h.run("reassign", "admin", {
      project_id: projectId,
      case_id: at.case.id,
      requirement_id: "approval",
      assignee_actor_ids: [h.people.approver.id],
    });
    await h.drain();
    const state = () =>
      h.sql("system", (tx) =>
        rows<{ assignments: string; notices: number }>(
          tx,
          sql`SELECT (SELECT string_agg(a.id::text || a.status, ',' ORDER BY a.id) FROM assignments a WHERE a.case_id = ${at.case.id}) AS assignments,
                     (SELECT count(*)::int FROM notifications n WHERE n.case_id = ${at.case.id}) AS notices`,
        ),
      );
    const before = await state();
    const revoked: { role_grant_id: string; role_id: string; project_id: string | null }[] = [];
    for (const g of await grantsOf(h.people.approver.memberId))
      if (g.role_id === roles.Approver) {
        await h.run("revoke-role", "admin", { role_grant_id: g.id });
        revoked.push({ role_grant_id: g.id, role_id: g.role_id, project_id: g.project_id });
      }
    h.clock.advance(3_000);
    await h.drain();
    for (const g of revoked)
      await h.run("grant-role", "admin", {
        member_id: h.people.approver.memberId,
        role_id: g.role_id,
        project_id: g.project_id,
        reason: "Undo of the revoke a moment before.",
      });
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    expect(await state()).toEqual(before);
  });

  it("revoking an invited member's grant repairs no case", async () => {
    const invited = await invite("admin", "rowan@example.com", "Approver", projectId);
    const repairs = () =>
      h.sql("admin", (tx) =>
        rows(tx, sql`SELECT id FROM jobs WHERE kind = 'reproject-open-cases'`),
      );
    const before = (await repairs()).length;
    const [held] = await grantsOf(invited.id);
    await h.run("revoke-role", "admin", { role_grant_id: held?.id });
    expect((await repairs()).length).toBe(before);
  });

  it("archives a project asked for twice at once, both answering it archived, never a deadlock", async () => {
    // Runtime audit R1-12: each held KEY SHARE from its check, then waited to take FOR UPDATE.
    const created = await h.run<Project>("create-project", "admin", { name: "Archived twice" });
    const held = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    // A write in flight on the project, holding what every write's check holds.
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT 1 FROM projects WHERE id = ${created.id} FOR KEY SHARE`);
      locked.resolve();
      await held.promise;
    });
    await locked.promise;
    const archive = () => h.run<Project>("archive-project", "admin", { project_id: created.id });
    const first = archive();
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, 1);
    const second = archive();
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, 2);
    held.resolve();
    await holding;
    const both = await Promise.allSettled([first, second]);
    expect(both.map((b) => b.status)).toEqual(["fulfilled", "fulfilled"]);
    for (const b of both) if (b.status === "fulfilled") expect(b.value.archived_at).not.toBeNull();
  });

  it("update-project renames; archive-project is refused over open cases, and an archived project's cases are read and never changed", async () => {
    facilitiesProcess = (await h.enable("purchase-request", facilities)).process.id;
    await fails(
      h.run("update-project", "approver", { project_id: projectId, name: "Buying" }),
      "not_permitted",
    );
    expect(
      await h.run<Project>("update-project", "reviewer", { project_id: projectId, name: "Buying" }),
    ).toMatchObject({ name: "Buying", slug: "purchasing", archived_at: null });
    const renamed = await h.run<Project & { updated_at: string }>("update-project", "admin", {
      project_id: projectId,
      name: "Purchasing",
    });
    // The name it already has changes nothing, so it is neither an audit entry nor an event.
    const same = await h.run<Project & { updated_at: string }>("update-project", "admin", {
      project_id: projectId,
      name: "Purchasing",
    });
    expect(same.updated_at).toEqual(renamed.updated_at);
    expect(await eventsOf("project.changed", projectId)).toEqual([
      projectEvent(projectId),
      projectEvent(projectId),
    ]);
    expect(
      (await auditOf("project.updated", projectId)).filter((a) => a.detail.name === "Purchasing"),
    ).toHaveLength(1);
    const changes = async () => (await eventsOf("project.changed", facilities)).length;
    const before = await changes();
    const start = (as: Person = "admin") =>
      h.run<{ case: { id: string } }>("start-case", as, {
        project_id: facilities,
        process_id: facilitiesProcess,
        intake_values: {
          amount: { amount: "100", currency: "USD" },
          item: "V",
          vendor: "V",
          reason: "R",
        },
      });
    const started = await start();
    const archive = () => h.runFull("archive-project", "admin", { project_id: facilities });
    await fails(
      archive(),
      "project-has-open-cases",
      refusals.projectHasOpenCases("Facilities and Grounds", 1).message,
    );
    const at = { project_id: facilities, case_id: started.case.id };
    await h.run("close-case", "admin", { ...at, reason: "Bought elsewhere." });
    const archived = (await archive()).body as Project;
    expect(archived.archived_at).not.toBeNull();
    expect((await archive()).body).toEqual(archived);
    expect((await auditOf("project.updated", facilities)).map((a) => a.detail)).toEqual([
      { archived: true },
    ]);
    // The refused archive and the repeated one change nothing, so neither is an event.
    expect(await changes()).toBe(before + 1);
    expect((await eventsOf("project.changed", facilities)).at(-1)).toEqual(
      projectEvent(facilities, { archived: true }),
    );
    const listed = async (input: Record<string, unknown>) =>
      (await h.run<Page<Project>>("list-projects", "admin", input)).items.map((p) => p.id);
    expect(await listed({})).not.toContain(facilities);
    expect(await listed({ include_archived: true })).toContain(facilities);
    // An upload there tells someone who cannot see the Project nothing of it, not that it is archived.
    const upload = { kind: "document", file_id: uuidv7(), document_type_slug: "quote" };
    await expect(
      h.run("add-evidence", "requester", {
        ...at,
        ...upload,
        original_name: "q.txt",
        requirement_id: "documents",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    // A command with no outside work, checked at its handler, answers the same (quality E-7).
    await fails(h.run("close-case", "requester", { ...at, reason: "Mine?" }), "not_found");
    // So does a write that names the Project and no Case: a start there.
    await expect(start("requester")).rejects.toMatchObject({
      code: "not_found",
      message: "That project was not found.",
    });
    expect(await h.run("get-case", "admin", at)).toMatchObject({
      case: { id: started.case.id, final_state: "closed" },
    });
    expect(
      await h.run<Project>("restore-project", "admin", { project_id: facilities }),
    ).toMatchObject({ archived_at: null });
    expect(await changes()).toBe(before + 2);
  });
});
