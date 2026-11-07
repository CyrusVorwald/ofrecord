import { uuidv7 } from "@ofrecord/db/ids";
import { organizationOnlyText } from "@ofrecord/schemas/permission-text";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { insertMember } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  fails,
  failure,
  type Harness,
  hasDatabase,
  roleIds,
  untilWaiting,
} from "../testing/harness.ts";
import { partyFixture } from "../testing/participants.ts";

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
  created_at: string;
  revoked_at: string | null;
  added?: boolean;
}
type Page<T> = { items: T[] };
type Removing = {
  open_cases: number;
  unasked_cases: number;
  webhooks: number;
  chat_accounts: number;
  confirmation: string;
} | null;

/**
 * The admin walkthrough's slice A (wave 7): a batch invite is one act, a role change is one act
 * whose Undo never takes back a grant it did not make, removing a member says first what it
 * changes, and an address-made name gives way to the identity provider's at first sign-in.
 */
describe.skipIf(!hasDatabase())("members as one act each", () => {
  let h: Harness;
  let projectId: string;
  let roles: Record<string, string>;

  const members = async () =>
    (await h.run<Page<Member>>("list-members", "admin", { limit: 200 })).items;
  const grantsOf = async (memberId: string) =>
    (await h.run<Page<Grant>>("list-role-grants", "admin", { member_id: memberId })).items;
  const rolesHeld = async (memberId: string) =>
    (await grantsOf(memberId))
      .filter((g) => g.project_id === projectId)
      .map((g) => g.role_id)
      .sort();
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
  const grant = (memberId: string, role: string) =>
    h.run<Grant>("grant-role", "admin", {
      member_id: memberId,
      role_id: roles[role],
      project_id: projectId,
    });
  const removing = async (memberId: string, by: "admin" | "reviewer" = "admin") =>
    (await h.run<{ removing: Removing }>("get-member", by, { member_id: memberId })).removing;

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    projectId = h.organization.projectId;
    roles = await roleIds(h);
    // The reviewer administers the Purchasing project.
    await grant(h.people.reviewer.memberId, "Project admin");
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

  it("invite-members refuses an outside participant's address at its index", async () => {
    const f = await partyFixture(h);
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    const refused = await failure(
      h.run("invite-members", "admin", {
        emails: ["new@example.com", "dana@ferncliff.example"],
        grants: grants("Viewer"),
      }),
    );
    expect(refused.details.issues).toEqual([
      { path: ["emails", 1], message: expect.stringContaining("is invited for") },
    ]);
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
  });

  it("invite-members and change-role refuse a member who administers nothing, and a project administrator outside their project", async () => {
    await fails(
      h.run("invite-members", "requester", {
        emails: ["oak@example.com"],
        grants: grants("Viewer"),
      }),
      "not_permitted",
    );
    await fails(
      h.run("invite-members", "reviewer", {
        emails: ["oak@example.com"],
        grants: grants("Viewer", null),
      }),
      "not_permitted",
    );
    const viewer = await grant(h.people.requester.memberId, "Viewer");
    await fails(
      h.run("change-role", "requester", { role_grant_id: viewer.id, role_id: roles.Contributor }),
      "not_permitted",
    );
    await h.run("revoke-role", "admin", { role_grant_id: viewer.id });
  });

  it("change-role revokes and grants at one instant, recorded once, with the re-routing held", async () => {
    const reviewer = h.people.reviewer.memberId;
    const viewer = await grant(reviewer, "Viewer");
    const recordedBefore = (await auditKinds(reviewer)).length;
    await h.drain();
    const changed = await h.run<Grant>("change-role", "reviewer", {
      role_grant_id: viewer.id,
      role_id: roles.Requester,
      reason: "Moved to buying.",
    });
    expect(changed).toMatchObject({
      role_id: roles.Requester,
      project_id: projectId,
      revoked_at: null,
      added: true,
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
    const recorded = (await auditKinds(reviewer)).slice(recordedBefore);
    expect(recorded).toEqual([
      {
        kind: "role.changed",
        subject_id: changed.id,
        detail: {
          member_id: reviewer,
          project_id: projectId,
          from_role_id: roles.Viewer,
          role_id: roles.Requester,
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
    expect(held[0]?.run_at.getTime()).toBe(h.clock.now().getTime() + UNDO_HOLD_MS);
    // The same role answers the grant as it is and records nothing.
    expect(
      await h.run<Grant>("change-role", "admin", {
        role_grant_id: changed.id,
        role_id: roles.Requester,
      }),
    ).toMatchObject({ id: changed.id, added: false });
    expect((await auditKinds(reviewer)).length).toBe(recordedBefore + 1);
    const back = await h.run<Grant>("change-role", "admin", {
      role_grant_id: changed.id,
      role_id: roles.Viewer,
    });
    expect(back).toMatchObject({ role_id: roles.Viewer, added: true });
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    await h.run("revoke-role", "admin", { role_grant_id: back.id });
  });

  it("a change onto a role already held keeps that grant and says it added none, so its Undo grants the old role back and takes nothing (review B1)", async () => {
    const requester = h.people.requester.memberId;
    const viewer = await grant(requester, "Viewer");
    const contributor = await grant(requester, "Contributor");
    expect(contributor.added).toBe(true);
    const held = await rolesHeld(requester);
    const changed = await h.run<Grant>("change-role", "admin", {
      role_grant_id: viewer.id,
      role_id: roles.Contributor,
    });
    expect(changed).toMatchObject({ id: contributor.id, added: false });
    expect(await rolesHeld(requester)).toEqual(held.filter((r) => r !== roles.Viewer));
    // The Undo the web sends when nothing was added: the old role granted again.
    await h.run("grant-role", "admin", {
      member_id: requester,
      role_id: roles.Viewer,
      project_id: projectId,
    });
    expect(await rolesHeld(requester)).toEqual(held);
    // A grant of a role already held answers that grant, and says it added none.
    expect(await grant(requester, "Contributor")).toMatchObject({
      id: contributor.id,
      added: false,
    });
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
    const viewer = await grant(h.people.requester.memberId, "Approver");
    await fails(
      h.run("change-role", "admin", { role_grant_id: viewer.id, role_id: roles.Admin }),
      "invalid",
      organizationOnlyText("Admin"),
    );
    await h.run("revoke-role", "admin", { role_grant_id: viewer.id });
  });

  it("two changes of one grant at once: one is made, the other told it changed", async () => {
    const pat = (
      await h.run<{ items: { member: Member }[] }>("invite-members", "admin", {
        emails: ["pat.race@example.com"],
        grants: grants("Viewer"),
      })
    ).items[0]?.member as Member;
    const [held] = await grantsOf(pat.id);
    const results = await Promise.allSettled([
      h.run("change-role", "admin", { role_grant_id: held?.id, role_id: roles.Contributor }),
      h.run("change-role", "admin", { role_grant_id: held?.id, role_id: roles.Requester }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await grantsOf(pat.id)).length).toBe(1);
    // A change crossed with a removal leaves the removed member holding nothing.
    const [now] = await grantsOf(pat.id);
    await Promise.allSettled([
      h.run("change-role", "admin", { role_grant_id: now?.id, role_id: roles.Viewer }),
      h.run("remove-member", "admin", { member_id: pat.id }),
    ]);
    expect(await grantsOf(pat.id)).toEqual([]);
  });

  it("two administrators demoting each other at once: one change is made, the other refused in a sentence (review R2-4)", async () => {
    await h.run("grant-role", "admin", {
      member_id: h.people.reviewer.memberId,
      role_id: roles.Admin,
      project_id: null,
    });
    const adminOf = async (memberId: string) =>
      (await grantsOf(memberId)).find((g) => g.role_id === roles.Admin && g.project_id === null);
    const [mine, theirs] = [
      await adminOf(h.people.admin.memberId),
      await adminOf(h.people.reviewer.memberId),
    ];
    const results = await Promise.allSettled([
      h.run("change-role", "admin", { role_grant_id: theirs?.id, role_id: roles.Viewer }),
      h.run("change-role", "reviewer", { role_grant_id: mine?.id, role_id: roles.Viewer }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refusal = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    // Told as the service tells it, never a failed query of the database's own refusal.
    expect(
      isServiceError(refusal.reason, "not_permitted") || isServiceError(refusal.reason, "refused"),
    ).toBe(true);
    // One administrator stays; the other is put back as Admin for the tests that follow.
    const left =
      (await adminOf(h.people.admin.memberId)) ?? (await adminOf(h.people.reviewer.memberId));
    expect(left).toBeDefined();
    if (!(await adminOf(h.people.admin.memberId)))
      await h.run("grant-role", "reviewer", {
        member_id: h.people.admin.memberId,
        role_id: roles.Admin,
        project_id: null,
      });
    const extra = await adminOf(h.people.reviewer.memberId);
    if (extra) await h.run("revoke-role", "admin", { role_grant_id: extra.id });
  });

  /** A new active member granted Admin across the organization, and their member id. */
  const anotherAdministrator = async (subject: string) => {
    const caller = await h.addMember(subject, `Admin ${subject}`);
    const member = (await members()).find((m) => m.actor_id === caller.actor.id) as Member;
    await h.run("grant-role", "admin", {
      member_id: member.id,
      role_id: roles.Admin,
      project_id: null,
    });
    return { caller, memberId: member.id };
  };
  /** A refusal said as the service says it: never a failed query of the database's own refusal. */
  const saidPlainly = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) =>
        isServiceError(r.reason, "not_permitted") || isServiceError(r.reason, "refused")
          ? r.reason.message
          : String(r.reason),
      );

  it("two administrators removing each other at once: one is removed, the other told plainly (review R3-2)", async () => {
    const one = await anotherAdministrator(`remove-one-${uuidv7().slice(-6)}`);
    const two = await anotherAdministrator(`remove-two-${uuidv7().slice(-6)}`);
    const results = await Promise.allSettled([
      h.run("remove-member", one.caller, { member_id: two.memberId }),
      h.run("remove-member", two.caller, { member_id: one.memberId }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(saidPlainly(results)).toEqual(["You no longer manage members."]);
    const standing = (await members())
      .filter((m) => m.id === one.memberId || m.id === two.memberId)
      .map((m) => m.status)
      .sort();
    expect(standing).toEqual(["active", "removed"]);
  });

  it("an invitation crossed with its inviter's demotion is made first or refused plainly (review R3-2)", async () => {
    for (const run of [1, 2, 3]) {
      const inviter = await anotherAdministrator(`demoted-${run}-${uuidv7().slice(-6)}`);
      const [held] = (await grantsOf(inviter.memberId)).filter((g) => g.role_id === roles.Admin);
      const results = await Promise.allSettled([
        h.run("invite-member", inviter.caller, {
          email: `crossed-${run}-${uuidv7().slice(-6)}@example.com`,
          grants: grants("Viewer", null),
        }),
        h.run("change-role", "admin", { role_grant_id: held?.id, role_id: roles.Viewer }),
      ]);
      expect(results[1]?.status).toBe("fulfilled");
      for (const said of saidPlainly(results))
        expect(said).toBe("You no longer administer this role.");
    }
  });

  it("an invitation to an address planted as still invited resets its sign-in to the address's own (review R3-4)", async () => {
    const email = `planted-${uuidv7().slice(-6)}@example.com`;
    const actorId = uuidv7();
    const memberId = uuidv7();
    const { organizationId } = h.organization;
    const by = h.people.admin.id;
    // Planted as the owner, the way no member may now (review R3-4), its checks at once so the
    // tables' row security is put back in the same transaction.
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      for (const t of ["actors", "members"])
        await tx.execute(sql.raw(`ALTER TABLE "${t}" NO FORCE ROW LEVEL SECURITY`));
      await tx.execute(
        sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
            VALUES (${actorId}, ${organizationId}, 'member', 'Planted', ${by})`,
      );
      await tx.execute(
        sql`INSERT INTO members (id, organization_id, actor_id, email, idp_issuer, idp_subject, status, created_by_actor_id)
            VALUES (${memberId}, ${organizationId}, ${actorId}, ${email}, 'https://idp.test', 'someone-else', 'invited', ${by})`,
      );
      for (const t of ["actors", "members"])
        await tx.execute(sql.raw(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY`));
    });
    await h.run("invite-member", "admin", { email, grants: grants("Viewer") });
    const claims = await h.sql("admin", (tx) =>
      rows<{ idp_issuer: string; idp_subject: string }>(
        tx,
        sql`SELECT idp_issuer, idp_subject FROM members WHERE id = ${memberId}`,
      ),
    );
    expect(claims).toEqual([{ idp_issuer: "invited", idp_subject: email }]);
  });

  it("a project's administrator still invites, the System writing the member (review R3-4)", async () => {
    const email = `by-project-admin-${uuidv7().slice(-6)}@example.com`;
    const made = await h.run<Member>("invite-member", "reviewer", {
      email,
      grants: grants("Viewer"),
    });
    expect(made.status).toBe("invited");
    expect(await rolesHeld(made.id)).toEqual([roles.Viewer]);
  });

  /**
   * Runs `write` while the System, in a transaction of its own, holds what it waits on (`hold`) and
   * takes away its caller's Admin grant; commits once the write waits on a lock, and answers the
   * write's settled result.
   */
  const whileDemoted = async (
    grantId: string,
    hold: ReturnType<typeof sql>,
    write: () => Promise<unknown>,
  ) => {
    let settled!: Promise<PromiseSettledResult<unknown>>;
    await h.sql("system", async (tx) => {
      await tx.execute(hold);
      await tx.execute(sql`UPDATE role_grants SET revoked_at = now() WHERE id = ${grantId}`);
      settled = write().then(
        (value) => ({ status: "fulfilled", value }) as const,
        (reason) => ({ status: "rejected", reason }) as const,
      );
      await expect
        .poll(
          async () =>
            (
              await h.db.execute<{ n: number }>(
                sql`SELECT count(*)::int AS n FROM pg_stat_activity
                     WHERE datname = current_database() AND wait_event_type = 'Lock'`,
              )
            ).rows[0]?.n,
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);
    });
    return settled;
  };
  const adminGrantOf = async (memberId: string) =>
    (await grantsOf(memberId)).find((g) => g.role_id === roles.Admin && g.project_id === null);

  it("an administrator demoted while update-role waits is refused, the role unchanged and nothing recorded (review R4-1)", async () => {
    const other = await anotherAdministrator(`update-role-${uuidv7().slice(-6)}`);
    const held = (await adminGrantOf(other.memberId)) as Grant;
    const role = roles.Viewer as string;
    const before = await h.sql("admin", (tx) =>
      rows<{ permissions: string[] }>(tx, sql`SELECT permissions FROM roles WHERE id = ${role}`),
    );
    const result = await whileDemoted(
      held.id,
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`administrators:${h.organization.organizationId}`}, 0))`,
      () =>
        h.run("update-role", other.caller, {
          role_id: role,
          permissions: { "project.export": false },
        }),
    );
    expect(result.status).toBe("rejected");
    const reason = (result as PromiseRejectedResult).reason;
    expect(isServiceError(reason, "not_permitted") && reason.message).toBe(
      "You no longer manage the organization.",
    );
    const after = await h.sql("admin", (tx) =>
      rows<{ permissions: string[] }>(tx, sql`SELECT permissions FROM roles WHERE id = ${role}`),
    );
    expect(after).toEqual(before);
    const recorded = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'role.updated' AND actor_id = ${other.caller.actor.id}`,
      ),
    );
    expect(recorded).toEqual([]);
  });

  it("an administrator demoted while update-join-role waits is told so plainly (review R4-2)", async () => {
    const other = await anotherAdministrator(`join-role-${uuidv7().slice(-6)}`);
    const held = (await adminGrantOf(other.memberId)) as Grant;
    const result = await whileDemoted(
      held.id,
      sql`SELECT id FROM organization_settings FOR UPDATE`,
      () => h.run("update-join-role", other.caller, { role_id: roles.Viewer }),
    );
    expect(result.status).toBe("rejected");
    const reason = (result as PromiseRejectedResult).reason;
    expect(isServiceError(reason, "not_permitted") && reason.message).toBe(
      "You no longer manage the organization.",
    );
  });

  it("an administrator demoted while update-organization waits is refused, the name unchanged and nothing recorded (owner, 2026-11-07)", async () => {
    const other = await anotherAdministrator(`rename-${uuidv7().slice(-6)}`);
    const held = (await adminGrantOf(other.memberId)) as Grant;
    const named = () =>
      h.sql("admin", (tx) =>
        rows<{ name: string }>(
          tx,
          sql`SELECT name FROM organizations WHERE id = ${h.organization.organizationId}`,
        ),
      );
    const before = await named();
    // A lock on the table, not the row, held by the owner: the rename's UPDATE waits for it before
    // it takes its snapshot, so it reads the demotion committed meanwhile, as a rename that began
    // just after it would.
    let settled!: Promise<PromiseSettledResult<unknown>>;
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE organizations IN SHARE MODE`);
      settled = h.run("update-organization", other.caller, { name: "Renamed while demoted" }).then(
        (value) => ({ status: "fulfilled", value }) as const,
        (reason) => ({ status: "rejected", reason }) as const,
      );
      await untilWaiting(h, sql`wait_event_type = 'Lock'`);
      await h.sql("system", (demote) =>
        demote.execute(sql`UPDATE role_grants SET revoked_at = now() WHERE id = ${held.id}`),
      );
    });
    const result = await settled;
    expect(result.status).toBe("rejected");
    expect(isServiceError((result as PromiseRejectedResult).reason, "not_permitted")).toBe(true);
    expect(await named()).toEqual(before);
    const recorded = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'settings.changed' AND actor_id = ${other.caller.actor.id}`,
      ),
    );
    expect(recorded).toEqual([]);
  });

  it("a change inside the Undo window and its Undo re-route nothing and send nothing", async () => {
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
    const approver = (await grantsOf(h.people.approver.memberId)).find(
      (g) => g.role_id === roles.Approver,
    );
    const changed = await h.run<Grant>("change-role", "admin", {
      role_grant_id: approver?.id,
      role_id: roles.Viewer,
    });
    h.clock.advance(3_000);
    await h.drain();
    await h.run("change-role", "admin", { role_grant_id: changed.id, role_id: roles.Approver });
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    expect(await state()).toEqual(before);
  });

  it("get-member says what removing a member changes, and only to who manages members", async () => {
    await h.purchaseToApproval();
    const first = await removing(h.people.approver.memberId);
    expect(first?.open_cases).toBeGreaterThanOrEqual(1);
    expect(first?.unasked_cases).toBeGreaterThanOrEqual(1);
    // Another approver in the project: the approval still waits on someone.
    const other = await grant(h.people.admin.memberId, "Approver");
    const second = await removing(h.people.approver.memberId);
    expect(second?.open_cases).toBe(first?.open_cases);
    // The pools now ask someone else; only an approval named to them alone still would not.
    expect(second?.unasked_cases).toBeLessThan(first?.unasked_cases ?? 0);
    expect(second?.confirmation).toContain(
      `${h.people.approver.displayName} can no longer sign in`,
    );
    await h.run("revoke-role", "admin", { role_grant_id: other.id });
    // A project administrator reads the member, not the preview.
    expect(await removing(h.people.approver.memberId, "reviewer")).toBeNull();
  });

  it("get-member counts the webhooks and chat accounts a removal turns off, and says nothing of a removed member", async () => {
    const hook = await h.run<{ id: string }>("create-webhook", "admin", {
      url: "http://127.0.0.1:9/hook",
    });
    await h.sql("system", (tx) =>
      tx.execute(sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, basis, connect_nonce, created_by_actor_id)
        VALUES (${uuidv7()}, ${h.organization.organizationId}, ${h.people.admin.id}, 'teams', 'members-tenant', 'members-admin', 'connected', ${uuidv7()}, ${h.people.admin.id})`),
    );
    expect(await removing(h.people.admin.memberId)).toMatchObject({
      webhooks: 1,
      chat_accounts: 1,
    });
    await h.run("delete-webhook", "admin", { webhook_id: hook.id });
    const gone = (
      await h.run<{ items: { member: Member }[] }>("invite-members", "admin", {
        emails: ["gone@example.com"],
        grants: grants("Viewer"),
      })
    ).items[0]?.member as Member;
    await h.run("remove-member", "admin", { member_id: gone.id });
    expect(await removing(gone.id)).toBeNull();
  });

  it("an address-made name gives way to the identity provider's at first sign-in, never a name someone wrote", async () => {
    const invited = await h.run<{ items: { member: Member }[] }>("invite-members", "admin", {
      emails: ["sam.ortiz@example.com"],
      grants: grants("Viewer"),
    });
    expect(invited.items[0]?.member.display_name).toBe("Sam Ortiz");
    const signedIn = await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "sam-ortiz",
        email: "sam.ortiz@example.com",
        emailVerified: true,
        name: "Samuel Ortiz-Vega",
      },
    });
    expect(signedIn.actor.displayName).toBe("Samuel Ortiz-Vega");
    // A name the administrator wrote stays.
    await h.run("invite-member", "admin", {
      email: "lena@example.com",
      display_name: "Lena from Finance",
      grants: grants("Viewer"),
    });
    const lena = await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "lena",
        email: "lena@example.com",
        emailVerified: true,
        name: "Lena Park",
      },
    });
    expect(lena.actor.displayName).toBe("Lena from Finance");
  });

  /** Signs in as a new subject with this address and, when given, the provider's name. */
  const firstSignIn = (subject: string, email: string, name?: string) =>
    h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject,
        email,
        emailVerified: true,
        ...(name ? { name } : {}),
      },
    });
  const renames = (actorId: string) =>
    h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'profile.renamed' AND actor_id = ${actorId}`,
      ),
    );

  it("the provider's name is recorded as the person's own rename, with its source", async () => {
    const ana = await h.run<Member>("invite-member", "admin", {
      email: "ana.lima@example.com",
      grants: grants("Viewer"),
    });
    await firstSignIn("ana", "ana.lima@example.com", "Ana Lima-Souza");
    expect(await renames(ana.actor_id)).toEqual([
      { detail: { from: "Ana Lima", to: "Ana Lima-Souza", source: "identity_provider" } },
    ]);
    // A member's page reads what was done to them and their own renames in one read (R3-N3).
    const about = await h.run<{ items: { kind: string }[] }>("list-audit-events", "admin", {
      about_actor_id: ana.actor_id,
      direction: "desc",
    });
    expect(about.items.map((e) => e.kind)).toEqual(["profile.renamed", "member.invited"]);
  });

  it("a name typed at the invitation stays, even one the address would have made (review R2-S2)", async () => {
    await h.run("invite-member", "admin", {
      email: "bo.chen@example.com",
      display_name: "Bo Chen",
      grants: grants("Viewer"),
    });
    const bo = await firstSignIn("bo", "bo.chen@example.com", "Robert Chen");
    expect(bo.actor.displayName).toBe("Bo Chen");
  });

  it("a sign-in with no name keeps the address's, and a later first sign-in still may not take one over a rename", async () => {
    const cy = await h.run<Member>("invite-member", "admin", {
      email: "cy.ng@example.com",
      grants: grants("Viewer"),
    });
    const first = await firstSignIn("cy", "cy.ng@example.com");
    expect(first.actor.displayName).toBe("Cy Ng");
    // The person renames themselves, is removed, and is invited again by their address.
    await h.run(
      "update-my-profile",
      { session: first.session, actor: first.actor, channel: "web" },
      { display_name: "Cyrus Ng" },
    );
    await h.run("remove-member", "admin", { member_id: cy.id });
    await h.run("invite-member", "admin", { email: "cy.ng@example.com", grants: grants("Viewer") });
    const again = await firstSignIn("cy-2", "cy.ng@example.com", "C. Ng");
    expect(again.actor.displayName).toBe("Cyrus Ng");
  });

  it("the operator's first administrator keeps the name typed for them (review R3-S2, P-a)", async () => {
    const slug = `typed-${h.slug}`;
    await h.service.createOrganization({
      name: "Typed",
      slug,
      admin: { email: "avery.op@example.com", displayName: "Avery Operator-Typed" },
    });
    const avery = await h.service.signIn({
      organizationSlug: slug,
      claims: {
        issuer: "https://idp.test",
        subject: "avery-op",
        email: "avery.op@example.com",
        emailVerified: true,
        name: "Provider Name",
      },
    });
    expect(avery.actor.displayName).toBe("Avery Operator-Typed");
  });

  it("a member invited with no record of how their name was made keeps it (review R3-S2, P-b)", async () => {
    await h.sql("admin", (tx) =>
      insertMember(tx, {
        email: "lena.p@example.com",
        displayName: "Lena from Finance",
        grants: [{ roleId: roles.Viewer as string, projectId }],
        now: h.clock.now(),
        organizationId: h.organization.organizationId,
        by: h.people.admin.id,
      }),
    );
    const lena = await firstSignIn("lena-p", "lena.p@example.com", "Lena Park");
    expect(lena.actor.displayName).toBe("Lena from Finance");
  });

  it("two first sign-ins at once rename once", async () => {
    const dee = await h.run<Member>("invite-member", "admin", {
      email: "dee.park@example.com",
      grants: grants("Viewer"),
    });
    const signed = await Promise.allSettled([
      firstSignIn("dee", "dee.park@example.com", "Deanna Park"),
      firstSignIn("dee", "dee.park@example.com", "Deanna Park"),
    ]);
    expect(signed.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await renames(dee.actor_id)).toHaveLength(1);
  });
});
