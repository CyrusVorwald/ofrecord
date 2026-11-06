import { readFileSync } from "node:fs";
import { sql, withSession } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationCommand } from "./create-organization.ts";
import { seedDevelopment } from "./seed.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/** The development seed (`pnpm seed`) and the command that makes an Organization, over Postgres. */
describe.skipIf(!hasDatabase())("the development seed", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it("seeds the development organization once and completes a partial seed on the next run", async () => {
    const slug = `seed-${t.harness.slug}`;
    const first = await seedDevelopment(t.service, slug);
    // The template's Roles only: Requester, Finance and Legal, and Approver.
    expect(first).toMatchObject({ created: true, slug, invited: 3, granted: 4 });
    const again = await seedDevelopment(t.service, slug);
    expect(again).toMatchObject({
      created: false,
      organizationId: first.organizationId,
      invited: 0,
      granted: 0,
    });
    // Each holds the template's Roles on the Purchasing Project under the realm's name for them,
    // so the requester holds Requester and nothing that reads every case.
    const seeded = await t.service.findOrganization(slug);
    if (!seeded) throw new Error("The seeded organization is missing.");
    const held = await withSession(
      t.harness.db,
      { organizationId: seeded.id, actorId: seeded.systemActorId },
      (tx) =>
        tx.execute(
          `SELECT a.display_name, r.name AS role, p.slug AS project FROM role_grants g
             JOIN members m ON m.id = g.member_id JOIN actors a ON a.id = m.actor_id
             JOIN roles r ON r.id = g.role_id JOIN projects p ON p.id = g.project_id
            WHERE m.email IN ('approver@example.com', 'requester@example.com') AND g.revoked_at IS NULL
            ORDER BY a.display_name, r.name`,
        ),
    );
    expect(held.rows).toEqual([
      { display_name: "Ada Approver", role: "Approver", project: "purchasing" },
      { display_name: "Riley Requester", role: "Requester", project: "purchasing" },
    ]);
    // Its Members are the compose Keycloak realm's users at example.com, each under the realm's
    // name for them; the realm's bouncer is the browser tests' own, invited by the test that needs it.
    const realm = JSON.parse(
      readFileSync(new URL("../../../dev/keycloak/ofrecord-realm.json", import.meta.url), "utf8"),
    ) as { users: { email: string; firstName: string; lastName: string }[] };
    const members = await withSession(
      t.harness.db,
      { organizationId: seeded.id, actorId: seeded.systemActorId },
      (tx) =>
        tx.execute(
          "SELECT m.email, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id ORDER BY m.email",
        ),
    );
    expect(members.rows).toEqual(
      realm.users
        .filter((u) => u.email.endsWith("@example.com"))
        .map((u) => ({ email: u.email, display_name: `${u.firstName} ${u.lastName}` }))
        .sort((a, b) => (a.email < b.email ? -1 : 1)),
    );
    // No project unless one is named: the administrator's first act is "New project".
    const created = await createOrganizationCommand(t.service, {
      name: "Acme",
      slug: `acme-${t.harness.slug}`,
      adminEmail: "admin@acme.example",
      adminName: "Avery Admin",
    });
    expect(created).toMatchObject({ created: true, projectId: null });
    const twice = await createOrganizationCommand(t.service, {
      name: "Acme",
      slug: `acme-${t.harness.slug}`,
      project: "Purchasing",
      adminEmail: "admin@acme.example",
      adminName: "Avery Admin",
    });
    expect(twice.created).toBe(false);
    const withProject = await createOrganizationCommand(t.service, {
      name: "Acme",
      slug: `acme-p-${t.harness.slug}`,
      project: "Purchasing",
      projectSlug: "buying",
      adminEmail: "admin@acme.example",
      adminName: "Avery Admin",
    });
    if (!withProject.created || !withProject.projectId) throw new Error("No project was created.");
    const project = await withSession(
      t.harness.db,
      { organizationId: withProject.organizationId, actorId: withProject.systemActorId },
      (tx) => tx.execute(sql`SELECT slug FROM projects WHERE id = ${withProject.projectId}`),
    );
    expect(project.rows).toEqual([{ slug: "buying" }]);
  });
});
