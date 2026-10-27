import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { one, rows } from "../session/index.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";
import { csvField } from "./members-export.ts";
import { nameFromEmail } from "./writes.ts";

interface Member {
  id: string;
  actor_id: string;
  email: string;
  display_name: string;
  status: string;
  created_at: string;
  joined_at: string | null;
  last_seen_at: string | null;
  away_until: string | null;
  invited_at: string | null;
}
type Page<T> = { items: T[] };

describe("a name from an address and a CSV field", () => {
  it("names a person from their address, and quotes what a CSV must", () => {
    expect(nameFromEmail("jane.doe@example.com")).toBe("Jane Doe");
    expect(nameFromEmail("lee_park-2+ops@example.com")).toBe("Lee Park 2 Ops");
    expect(csvField("plain")).toBe("plain");
    expect(csvField('Approver, "lead"')).toBe('"Approver, ""lead"""');
  });
});

/** The members table's reads and writes (wave 7, SA-1, SA-2, SA-8). */
describe.skipIf(!hasDatabase())("the members table", () => {
  let h: Harness;
  let roleId: string;
  let projectId: string;

  const members = async (as: "admin" | "requester" = "admin") =>
    (await h.run<Page<Member>>("list-members", as, {})).items;
  const auditOf = (kind: string) =>
    h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown>; actor_id: string }>(
        tx,
        sql`SELECT detail, actor_id FROM audit_events WHERE kind = ${kind} ORDER BY id`,
      ),
    );

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    projectId = h.organization.projectId;
    roleId = await h.roleId("Requester");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("invites without a name, the address naming them, and says when each joined and was last seen", async () => {
    const invited = await h.run<Member>("invite-member", "admin", {
      email: "jane.doe@example.com",
      grants: [{ role_id: roleId, project_id: projectId }],
    });
    expect(invited).toMatchObject({ display_name: "Jane Doe", status: "invited", joined_at: null });
    expect(invited.invited_at).toBe(h.clock.now().toISOString());
    // She signs in an hour after the invitation: joined is the sign-in, not when she was invited.
    h.clock.advance(3_600_000);
    const signedIn = await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "jane",
        email: "jane.doe@example.com",
        emailVerified: true,
      },
    });
    await h.service.sessions.create({ signedIn, channel: "web" });
    const jane = (await members()).find((m) => m.email === "jane.doe@example.com");
    expect(jane?.status).toBe("active");
    expect(jane?.joined_at).toBe(h.clock.now().toISOString());
    expect(jane?.joined_at).not.toBe(invited.created_at);
    expect(jane?.last_seen_at).toBe(h.clock.now().toISOString());
    // Only who manages members reads when others were last seen; a requester and a project's
    // administrator read when each joined alone.
    const read = (await members("requester")).find((m) => m.email === "jane.doe@example.com");
    expect(read?.last_seen_at).toBeNull();
    expect(read?.joined_at).toBe(jane?.joined_at);
    await h.grantRole("reviewer", "Project admin", projectId);
    const byProjectAdmin = (await h.run<Page<Member>>("list-members", "reviewer", {})).items;
    expect(byProjectAdmin.every((m) => m.last_seen_at === null)).toBe(true);
    expect(byProjectAdmin.find((m) => m.email === "jane.doe@example.com")?.joined_at).toBe(
      jane?.joined_at,
    );
  });

  it("says when a removed member was last invited, once invited again", async () => {
    const pat = await h.run<Member>("invite-member", "admin", {
      email: "pat.again@example.com",
      grants: [{ role_id: roleId, project_id: projectId }],
    });
    await h.run("remove-member", "admin", { member_id: pat.id });
    h.clock.advance(86_400_000);
    const again = await h.run<Member>("invite-member", "admin", {
      email: "pat.again@example.com",
      grants: [{ role_id: roleId, project_id: projectId }],
    });
    expect(again.invited_at).toBe(h.clock.now().toISOString());
    expect(again.invited_at).not.toBe(pat.invited_at);
  });

  it("revoke-role and grant-role keep their reason in the audit entry", async () => {
    const reviewer = h.people.reviewer.memberId;
    const granted = await h.run<{ id: string }>("grant-role", "admin", {
      member_id: reviewer,
      role_id: roleId,
      project_id: projectId,
      reason: "Covers intake this month",
    });
    await h.run("revoke-role", "admin", { role_grant_id: granted.id, reason: "Intake is staffed" });
    const revoked = await auditOf("role.revoked");
    expect(revoked.at(-1)?.detail).toMatchObject({ reason: "Intake is staffed" });
    expect((await auditOf("role.granted")).at(-1)?.detail).toMatchObject({
      reason: "Covers intake this month",
    });
  });

  it("export-members answers the table as CSV, filtered as it is, and records the export", async () => {
    const all = await h.run<{ csv: string; count: number; filename: string }>(
      "export-members",
      "admin",
      {},
    );
    expect(all.count).toBe((await members()).length);
    const [header, ...lines] = all.csv.trim().split("\r\n");
    expect(header).toBe("Name,Email,Status,Roles,Joined,Last seen");
    expect(lines).toHaveLength(all.count);
    expect(all.filename).toMatch(/^members-\d{4}-\d{2}-\d{2}\.csv$/);
    const jane = await h.run<{ csv: string; count: number }>("export-members", "admin", {
      q: "jane",
      status: "active",
    });
    expect(jane.count).toBe(1);
    expect(jane.csv).toContain("Jane Doe,jane.doe@example.com,active,Requester in Purchasing,");
    expect((await auditOf("members.exported")).at(-1)).toEqual({
      detail: { count: 1, q: "jane", status: "active" },
      actor_id: h.people.admin.id,
    });
    await fails(h.run("export-members", "requester", {}), "not_permitted");
  });

  it("export-members keeps no file for a replay of its key, which runs it again (second review S5)", async () => {
    const key = uuidv7();
    type Answer = { csv: string; count: number };
    const first = await h.runFull<Answer>("export-members", "admin", {}, { idempotencyKey: key });
    const kept = await h.sql("admin", (tx) =>
      one<{ response: unknown }>(tx, sql`SELECT response FROM idempotency_keys WHERE key = ${key}`),
    );
    expect(JSON.stringify(kept?.response ?? null)).not.toContain("jane.doe@example.com");
    const again = await h.runFull<Answer>("export-members", "admin", {}, { idempotencyKey: key });
    expect(again.replayed).toBe(false);
    expect(again.body.csv).toBe(first.body.csv);
  });

  it("export-members leads every field a spreadsheet would read as a formula with a quote", async () => {
    for (const [n, name] of ["=HYPERLINK(1)", "+1", "-2", "@SUM(A1)"].entries())
      await h.run("invite-member", "admin", {
        email: `formula${n}@example.com`,
        display_name: name,
        grants: [{ role_id: roleId, project_id: projectId }],
      });
    const { csv } = await h.run<{ csv: string }>("export-members", "admin", { q: "formula" });
    const names = csv
      .trim()
      .split("\r\n")
      .slice(1)
      .map((line) => line.split(",")[0]);
    expect(names.sort()).toEqual(["'+1", "'-2", "'=HYPERLINK(1)", "'@SUM(A1)"].sort());
  });

  it("revoking the last administrator's grant is refused with a reason given too", async () => {
    const grants = (
      await h.run<
        Page<{ id: string; member_id: string; role_id: string; project_id: string | null }>
      >("list-role-grants", "admin", { member_id: h.people.admin.memberId })
    ).items;
    const admin = await h.roleId("Admin");
    const own = grants.find((g) => g.role_id === admin && g.project_id === null);
    await fails(
      h.run("revoke-role", "admin", { role_grant_id: own?.id, reason: "Leaving" }),
      "last-administrator",
    );
  });

  it("update-organization renames it, keeps its slug, and is for whoever manages it", async () => {
    const renamed = await h.run<{ name: string; slug: string }>("update-organization", "admin", {
      name: "Harbor County",
    });
    expect(renamed).toEqual({
      id: h.organization.organizationId,
      name: "Harbor County",
      short_name: null,
      slug: h.slug,
    });
    expect((await auditOf("settings.changed")).at(-1)?.detail).toEqual({
      setting: "name",
      from: `Org ${h.slug}`,
      to: "Harbor County",
    });
    await fails(h.run("update-organization", "requester", { name: "Mine" }), "not_permitted");
    // A short name for who outside people's emails are from, kept until cleared (wave 7, O1).
    const short = await h.run<{ short_name: string | null }>("update-organization", "admin", {
      name: "Harbor County",
      short_name: "Harbor",
    });
    expect(short.short_name).toBe("Harbor");
    expect(
      (
        await h.run<{ short_name: string | null }>("update-organization", "admin", {
          name: "Harbor County",
        })
      ).short_name,
    ).toBe("Harbor");
    expect((await auditOf("settings.changed")).at(-1)?.detail).toEqual({
      setting: "short_name",
      from: null,
      to: "Harbor",
    });
    expect(
      (
        await h.run<{ short_name: string | null }>("update-organization", "admin", {
          name: "Harbor County",
          short_name: null,
        })
      ).short_name,
    ).toBeNull();
  });
});
