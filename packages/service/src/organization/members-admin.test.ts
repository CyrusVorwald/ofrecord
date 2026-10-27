import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REVOKE_HOLD_MS } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import { createHarness, fails, failure, type Harness, hasDatabase } from "../testing/harness.ts";

interface Member {
  id: string;
  actor_id: string;
  email: string;
  status: string;
}
interface Grant {
  id: string;
  member_id: string;
  role_id: string;
  project_id: string | null;
  created_at: string;
  revoked_at: string | null;
}
type Page<T> = { items: T[] };

/**
 * The admin walkthrough's slice A (wave 7): a batch invite is one act, a role change is one act,
 * and removing a member says first what it changes; and slice D's project made from a template.
 */
describe.skipIf(!hasDatabase())("members as one act each", () => {
  let h: Harness;
  let projectId: string;
  const roles: Record<string, string> = {};

  const members = async () =>
    (await h.run<Page<Member>>("list-members", "admin", { limit: 200 })).items;
  const grantsOf = async (memberId: string) =>
    (await h.run<Page<Grant>>("list-role-grants", "admin", { member_id: memberId })).items;
  const auditKinds = (memberId: string) =>
    h.sql("admin", (tx) =>
      rows<{ kind: string; subject_id: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT e.kind, e.subject_id, e.detail FROM audit_events e
             JOIN members m ON m.actor_id = e.affected_actor_id
            WHERE m.id = ${memberId} AND e.kind LIKE 'role.%' ORDER BY e.id`,
      ),
    );
  const grants = (role: string, project: string | null = projectId) => [
    { role_id: roles[role], project_id: project },
  ];

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    projectId = h.organization.projectId;
    for (const r of (await h.run<Page<{ id: string; name: string }>>("list-roles", "admin", {}))
      .items)
      roles[r.name] = r.id;
    // The reviewer administers the Purchasing project.
    await h.run("grant-role", "admin", {
      member_id: h.people.reviewer.memberId,
      role_id: roles["Project admin"],
      project_id: projectId,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("invite-members invites no one when any address is refused, and says each problem at its address", async () => {
    const before = (await members()).length;
    const refused = await failure(
      h.run("invite-members", "admin", {
        emails: ["kim@example.com", h.people.approver.email, "lee@example.com"],
        display_name: "Kim Lee",
        grants: grants("Requester"),
      }),
    );
    expect(refused.code).toBe("invalid");
    expect(refused.details.issues).toEqual([
      { path: ["display_name"], message: "A name is for one address." },
      {
        path: ["emails", 1],
        message: `${h.people.approver.displayName} is already a member. Grant them a role instead.`,
      },
    ]);
    expect((await members()).length).toBe(before);
    // Its dry run answers the same, and a good batch's dry run writes nothing.
    await fails(
      h.run(
        "invite-members",
        "admin",
        { emails: [h.people.approver.email], grants: grants("Requester") },
        { dryRun: true },
      ),
      "invalid",
    );
    const rehearsed = await h.run<{ items: { email: string; outcome: string }[] }>(
      "invite-members",
      "admin",
      { emails: ["kim@example.com", "lee@example.com"], grants: grants("Requester") },
      { dryRun: true },
    );
    expect(rehearsed.items.map((i) => i.outcome)).toEqual(["invited", "invited"]);
    expect((await members()).length).toBe(before);
  });

  it("invite-members invites each address once, invites one still invited again, and records each", async () => {
    const first = await h.runFull<{ items: { email: string; outcome: string; member: Member }[] }>(
      "invite-members",
      "admin",
      {
        emails: ["kim@example.com", "lee@example.com", "KIM@example.com"],
        grants: grants("Requester"),
      },
    );
    expect(first.status).toBe(201);
    expect(first.body.items.map((i) => [i.email, i.outcome, i.member.status])).toEqual([
      ["kim@example.com", "invited", "invited"],
      ["lee@example.com", "invited", "invited"],
    ]);
    const again = await h.run<{ items: { outcome: string; member: Member }[] }>(
      "invite-members",
      "admin",
      { emails: ["kim@example.com", "noor@example.com"], grants: grants("Viewer") },
    );
    expect(again.items.map((i) => i.outcome)).toEqual(["invited_again", "invited"]);
    const kim = first.body.items[0]?.member as Member;
    expect((await grantsOf(kim.id)).map((g) => g.role_id).sort()).toEqual(
      [roles.Requester, roles.Viewer].sort(),
    );
    const invitations = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'member.invited' AND subject_id = ${kim.id}`,
      ),
    );
    expect(invitations).toHaveLength(2);
    // A project administrator invites into their own project only.
    await fails(
      h.run("invite-members", "reviewer", {
        emails: ["oak@example.com"],
        grants: grants("Viewer", null),
      }),
      "not_permitted",
    );
  });

  it("change-role revokes and grants at one instant, recorded once, with the re-routing held", async () => {
    const reviewer = h.people.reviewer.memberId;
    const viewer = await h.run<Grant>("grant-role", "admin", {
      member_id: reviewer,
      role_id: roles.Viewer,
      project_id: projectId,
    });
    const recordedBefore = (await auditKinds(reviewer)).length;
    await h.drain();
    const changed = await h.run<Grant>("change-role", "reviewer", {
      role_grant_id: viewer.id,
      role_id: roles.Contributor,
      reason: "Moved to buying.",
    });
    expect(changed).toMatchObject({
      role_id: roles.Contributor,
      project_id: projectId,
      revoked_at: null,
    });
    const old = (
      await h.sql("admin", (tx) =>
        rows<{ revoked_at: Date }>(
          tx,
          sql`SELECT revoked_at FROM role_grants WHERE id = ${viewer.id}`,
        ),
      )
    )[0];
    // Never both: the old grant ends at the instant the new one starts.
    expect(old?.revoked_at.toISOString()).toBe(new Date(changed.created_at).toISOString());
    const inForce = (await grantsOf(reviewer)).filter((g) => g.project_id === projectId);
    expect(inForce.map((g) => g.role_id)).not.toContain(roles.Viewer);
    expect(inForce.map((g) => g.role_id)).toContain(roles.Contributor);
    const recorded = (await auditKinds(reviewer)).slice(recordedBefore);
    expect(recorded).toEqual([
      {
        kind: "role.changed",
        subject_id: changed.id,
        detail: {
          member_id: reviewer,
          project_id: projectId,
          from_role_id: roles.Viewer,
          role_id: roles.Contributor,
          from_grant_id: viewer.id,
          reason: "Moved to buying.",
        },
      },
    ]);
    // The re-routing waits out the Undo window.
    const held = await h.sql("admin", (tx) =>
      rows<{ run_at: Date }>(
        tx,
        sql`SELECT run_at FROM jobs WHERE kind = 'reproject-open-cases' AND completed_at IS NULL`,
      ),
    );
    expect(held.length).toBe(1);
    expect(held[0]?.run_at.getTime()).toBe(h.clock.now().getTime() + REVOKE_HOLD_MS);
    // The same role answers the grant as it is and records nothing.
    expect(
      (
        await h.run<Grant>("change-role", "admin", {
          role_grant_id: changed.id,
          role_id: roles.Contributor,
        })
      ).id,
    ).toBe(changed.id);
    expect((await auditKinds(reviewer)).length).toBe(recordedBefore + 1);
    // Undo inside the window is the change back, and leaves one grant of the old role.
    const back = await h.run<Grant>("change-role", "admin", {
      role_grant_id: changed.id,
      role_id: roles.Viewer,
    });
    expect(back.role_id).toBe(roles.Viewer);
    h.clock.advance(REVOKE_HOLD_MS);
    await h.drain();
    expect((await grantsOf(reviewer)).filter((g) => g.role_id === roles.Viewer)).toHaveLength(1);
  });

  it("change-role is refused across the organization to a project administrator, into an organization role in a project, and from the last administrator", async () => {
    const admin = (await grantsOf(h.people.admin.memberId)).find((g) => g.role_id === roles.Admin);
    await fails(
      h.run("change-role", "reviewer", { role_grant_id: admin?.id, role_id: roles.Viewer }),
      "not_permitted",
    );
    await fails(
      h.run("change-role", "admin", { role_grant_id: admin?.id, role_id: roles.Viewer }),
      "last-administrator",
    );
    const viewer = await h.run<Grant>("grant-role", "admin", {
      member_id: h.people.requester.memberId,
      role_id: roles.Viewer,
      project_id: projectId,
    });
    await fails(
      h.run("change-role", "admin", { role_grant_id: viewer.id, role_id: roles.Admin }),
      "invalid",
      "Admin is granted across the organization.",
    );
  });

  it("get-member says what removing a member changes, and only to who manages members", async () => {
    const at = await h.purchaseToApproval();
    const removing = async () =>
      (
        await h.run<{
          removing: { open_cases: number; unasked_cases: number; confirmation: string } | null;
        }>("get-member", "admin", { member_id: h.people.approver.memberId })
      ).removing;
    const first = await removing();
    expect(first).toMatchObject({
      open_cases: expect.any(Number),
      unasked_cases: expect.any(Number),
    });
    expect(first?.open_cases).toBeGreaterThanOrEqual(1);
    expect(first?.unasked_cases).toBe(first?.open_cases);
    // Another approver in the project: the approval still waits on someone.
    const other = await h.run<Grant>("grant-role", "admin", {
      member_id: h.people.admin.memberId,
      role_id: roles.Approver,
      project_id: projectId,
    });
    const second = await removing();
    expect(second?.open_cases).toBe(first?.open_cases);
    expect(second?.unasked_cases).toBe(0);
    expect(second?.confirmation).toContain(
      `${h.people.approver.displayName} can no longer sign in`,
    );
    await h.run("revoke-role", "admin", { role_grant_id: other.id });
    expect(at.case.id).toBeTruthy();
    // A project administrator reads the member, not the preview.
    expect(
      (
        await h.run<{ removing: unknown }>("get-member", "reviewer", {
          member_id: h.people.approver.memberId,
        })
      ).removing,
    ).toBeNull();
  });

  it("create-project with a template makes the project and its process in one act", async () => {
    const made = await h.runFull<{ id: string }>("create-project", "admin", {
      name: "Housing grants",
      template: "purchase-request",
    });
    expect(made.status).toBe(201);
    const processes = await h.run<Page<{ project_id: string }>>("list-processes", "admin", {
      project_id: made.body.id,
    });
    expect(processes.items).toHaveLength(1);
    // A template that does not exist makes no project.
    await fails(
      h.run("create-project", "admin", {
        name: "Weatherization",
        template: "nothing-by-this-name",
      }),
      "invalid",
      "There is no template by that name.",
    );
    const projects = await h.run<Page<{ name: string }>>("list-projects", "admin", {});
    expect(projects.items.map((p) => p.name)).not.toContain("Weatherization");
  });
});
