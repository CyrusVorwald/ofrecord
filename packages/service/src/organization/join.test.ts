import type { IdentityClaims } from "@ofrecord/ports";
import { domainVerificationRecord } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * Joining by email domain (owner, 22 October; review B1 to S3, S10): which domains an
 * administrator may add and how each is verified, which role people who join get, and who the
 * sign-up page lets join: a removed address never, an invited one by its invitation, one identity
 * and one domain within their day's limits, and a double press once.
 */
describe.skipIf(!hasDatabase())("joining by email domain", () => {
  let h: Harness;
  let other: Harness;
  beforeAll(async () => {
    h = await createHarness();
    other = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await other?.close();
  });
  type Join = {
    domains: { domain: string; verified_by: string | null; record: string }[];
    role_id: string | null;
    own_domain: string | null;
    offered: boolean;
    dns: boolean;
  };
  const state = (at = h) => at.run<Join>("get-join-domains", "admin", {});
  let n = 0;
  /** A verified sign-in the provider has not seen in this Organization, at `email`. */
  const claims = (email: string, more: Partial<IdentityClaims> = {}): IdentityClaims => ({
    issuer: "https://idp.test",
    subject: `joiner-${++n}`,
    email,
    emailVerified: true,
    ...more,
  });
  const join = (c: IdentityClaims, more: { perDay?: number; perDomain?: number } = {}) =>
    h.service.signUp.join({ claims: c, slug: h.slug, channel: "web", ...more });
  /** The admin's address, set past row-level security, for as long as `body` runs. */
  const withAdminAt = async (email: string, body: () => Promise<void>) => {
    const set = (to: string) =>
      h.db.transaction(async (tx) => {
        await tx.execute(sql`ALTER TABLE members NO FORCE ROW LEVEL SECURITY`);
        await tx.execute(
          sql`UPDATE members SET email = ${to} WHERE actor_id = ${h.people.admin.id}`,
        );
        await tx.execute(sql`ALTER TABLE members FORCE ROW LEVEL SECURITY`);
      });
    await set(email);
    try {
      await body();
    } finally {
      await set(h.people.admin.email);
    }
  };

  it("is off until an administrator adds a domain, never a public mail service's", async () => {
    expect(await state()).toEqual({
      domains: [],
      role_id: null,
      own_domain: "example.com",
      offered: true,
      dns: true,
    });
    const viewer = await h.roleId("Viewer");
    for (const domain of [
      "gmail.com",
      "comcast.net",
      "yahoo.co.uk",
      "mail.qq.com",
      "burner.example",
    ])
      await fails(
        h.run("add-join-domain", "admin", { domain, role_id: viewer }),
        "join-domain-public",
      );
    // An administrator whose own address is at a public service has no domain of their own.
    for (const email of ["pat@gmail.com", "pat@comcast.net", "pat@yahoo.co.uk"])
      await withAdminAt(email, async () => expect((await state()).own_domain).toBeNull());
    await fails(h.run("get-join-domains", "requester", {}), "not_permitted");
  });

  it("takes a role that only takes part: never one that administers or manages", async () => {
    await fails(h.run("add-join-domain", "admin", { domain: "example.com" }), "invalid");
    for (const role of ["Admin", "Project admin"])
      await fails(
        h.run("add-join-domain", "admin", {
          domain: "example.com",
          role_id: await h.roleId(role),
        }),
        "invalid",
      );
  });

  it("verifies the administrator's own domain at once, and another by its TXT record", async () => {
    const viewer = await h.roleId("Viewer");
    const own = await h.run<Join>("add-join-domain", "admin", {
      domain: " Example.COM ",
      role_id: viewer,
    });
    expect(own.domains).toMatchObject([{ domain: "example.com", verified_by: "address" }]);
    expect(
      (await h.auditDetails("settings.changed", h.organization.organizationId)).at(-1),
    ).toMatchObject({
      setting: "join_domains",
      from: { domains: [], role: null },
      to: { domains: ["example.com"], role: "Viewer" },
    });
    const waiting = await h.run<Join>("add-join-domain", "admin", { domain: "branch.example" });
    const pending = waiting.domains.find((d) => d.domain === "branch.example");
    expect(pending?.verified_by).toBeNull();
    expect(pending?.record).toMatch(/^ofrecord-domain-verification=[0-9a-f]{32}$/);
    await fails(
      h.run("verify-join-domain", "admin", { domain: "branch.example" }),
      "join-domain-unverified",
    );
    h.ports.domainRecords.publish("branch.example", pending?.record ?? "");
    const verified = await h.run<Join>("verify-join-domain", "admin", { domain: "branch.example" });
    expect(verified.domains.find((d) => d.domain === "branch.example")?.verified_by).toBe("dns");
    // The record is the token's, and no other organization's.
    expect(pending?.record).toBe(domainVerificationRecord(pending?.record.split("=")[1] ?? ""));
  });

  it("lets one organization alone hold a verified domain (review S2)", async () => {
    await fails(
      other.run("add-join-domain", "admin", {
        domain: "example.com",
        role_id: await other.roleId("Viewer"),
      }),
      "join-domain-taken",
    );
    // Waiting for its record holds nothing, and the record cannot verify a domain held elsewhere.
    const waiting = await other.run<Join>("add-join-domain", "admin", {
      domain: "branch.example",
      role_id: await other.roleId("Viewer"),
    });
    other.ports.domainRecords.publish("branch.example", waiting.domains[0]?.record ?? "");
    await fails(
      other.run("verify-join-domain", "admin", { domain: "branch.example" }),
      "join-domain-taken",
    );
  });

  it("joins a verified address with the join role, recorded as member.joined", async () => {
    const lee = claims("lee@example.com", { name: "Lee Park" });
    expect(await h.service.signUp.joinable(lee)).toEqual([{ slug: h.slug, name: `Org ${h.slug}` }]);
    // Not verified by the provider: nothing to join.
    expect(await h.service.signUp.joinable({ ...lee, emailVerified: false })).toEqual([]);
    expect(await join({ ...lee, emailVerified: false })).toEqual({ refused: "not-joinable" });
    const joined = await join(lee);
    if (!("signedIn" in joined)) throw new Error(JSON.stringify(joined));
    expect(joined.signedIn.actor.displayName).toBe("Lee Park");
    const [row] = await h.sql("admin", (tx) =>
      rows<{ id: string; status: string; role: string; project_id: string | null }>(
        tx,
        sql`SELECT m.id, m.status, r.name AS role, g.project_id FROM members m
              JOIN role_grants g ON g.member_id = m.id JOIN roles r ON r.id = g.role_id
             WHERE m.actor_id = ${joined.signedIn.actor.id}`,
      ),
    );
    expect(row).toMatchObject({ status: "active", role: "Viewer", project_id: null });
    expect(await h.auditDetails("member.joined", row?.id ?? "")).toMatchObject([
      { email_domain: "example.com" },
    ]);
    // Joined, it is not offered again, and a second post signs in.
    expect(await h.service.signUp.joinable(lee)).toEqual([]);
    const again = await join(lee);
    expect("signedIn" in again && again.signedIn.actor.id).toBe(joined.signedIn.actor.id);
  });

  it("a join tells the Organization's Members member.changed, naming the new member's Actor", async () => {
    const kim = claims("kim@example.com", { name: "Kim Lee" });
    const joined = await join(kim);
    if (!("signedIn" in joined)) throw new Error(JSON.stringify(joined));
    const actorId = joined.signedIn.actor.id;
    const [member] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${actorId}`),
    );
    const changes = (at: Harness, by: "approver" | "admin") =>
      at.sql(by, (tx) =>
        rows<{ project_id: string | null; payload: Record<string, unknown> }>(
          tx,
          sql`SELECT project_id, payload FROM events
               WHERE type = 'member.changed' AND subject_id = ${member?.id ?? ""}
               ORDER BY sequence`,
        ),
      );
    // Another Member reads it; another Organization's administrator does not.
    expect(await changes(h, "approver")).toEqual([
      { project_id: null, payload: { actor_id: actorId } },
    ]);
    expect(await changes(other, "admin")).toEqual([]);
    // A second press signs in and tells no one again.
    const again = await join(kim);
    expect("signedIn" in again && again.signedIn.actor.id).toBe(actorId);
    expect(await changes(h, "approver")).toHaveLength(1);
  });

  it("joins once on a double press (review S1)", async () => {
    const mo = claims("mo@example.com");
    const both = await Promise.all([join(mo), join(mo)]);
    const ids = both.map((o) => ("signedIn" in o ? o.signedIn.actor.id : JSON.stringify(o)));
    expect(ids[0]).toBe(ids[1]);
    const members = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM members WHERE lower(email) = 'mo@example.com'`),
    );
    expect(members).toHaveLength(1);
  });

  it("takes an invitation, and keeps a removed address out (review B2)", async () => {
    const viewer = await h.roleId("Viewer");
    const invited = await h.run<{ id: string; actor_id: string }>("invite-member", "admin", {
      email: "quinn@example.com",
      grants: [{ role_id: viewer, project_id: h.organization.projectId }],
    });
    const quinn = await join(claims("Quinn@example.com"));
    expect("signedIn" in quinn && quinn.signedIn.actor.id).toBe(invited.actor_id);
    const ana = await h.run<{ id: string }>("invite-member", "admin", {
      email: "ana@example.com",
      grants: [{ role_id: viewer, project_id: h.organization.projectId }],
    });
    await h.run("remove-member", "admin", { member_id: ana.id });
    // A cancelled invitation, and a member removed after joining, from a fresh account.
    expect(await h.service.signUp.joinable(claims("ana@example.com"))).toEqual([]);
    expect(await join(claims("ana@example.com"))).toEqual({ refused: "removed" });
    const lee = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM members WHERE email = 'lee@example.com'`),
    );
    await h.run("remove-member", "admin", { member_id: lee[0]?.id });
    expect(await join(claims("lee@example.com"))).toEqual({ refused: "removed" });
  });

  it("holds an identity and a domain to their day's limits", async () => {
    expect(await join(claims("rio@example.com"), { perDay: 0 })).toEqual({
      limited: "identity",
    });
    expect(await join(claims("sam@branch.example"), { perDomain: 0 })).toEqual({
      limited: "domain",
    });
    const sam = await join(claims("sam@branch.example"), { perDomain: 1 });
    expect("signedIn" in sam).toBe(true);
    expect(await join(claims("tess@branch.example"), { perDomain: 1 })).toEqual({
      limited: "domain",
    });
  });

  it("stops letting a domain join once removed, and changes the role on its own", async () => {
    const contributor = await h.roleId("Contributor");
    const changed = await h.run<Join>("update-join-role", "admin", { role_id: contributor });
    expect(changed.role_id).toBe(contributor);
    await fails(
      h.run("update-join-role", "admin", { role_id: await h.roleId("Project admin") }),
      "invalid",
    );
    expect(await h.run("remove-join-domain", "admin", { domain: "branch.example" })).toEqual({
      id: "branch.example",
      deleted: true,
    });
    expect((await state()).domains.map((d) => d.domain)).toEqual(["example.com"]);
    expect(await join(claims("uma@branch.example"))).toEqual({ refused: "not-joinable" });
  });
});
