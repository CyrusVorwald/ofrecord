import { createDb } from "@ofrecord/db";
import type { Service } from "@ofrecord/service";
import { createOrganizationCommand } from "./create-organization.ts";
import { loadProfile, requireDevProfile, serviceFor } from "./profile.ts";

const realmUsers = [
  ["requester@example.com", "Riley Requester", ["Requester"]],
  ["reviewer@example.com", "Rowan Reviewer", ["Finance", "Legal"]],
  ["approver@example.com", "Ada Approver", ["Approver"]],
] as const;

/**
 * The development Organization `example`, named Example unless `name` says otherwise, matching the
 * compose Keycloak realm (dev/keycloak). Each realm user is invited under its realm name and
 * becomes a Member on first sign-in. The purchase
 * request template is installed, and only its Roles are granted on the Purchasing Project, so the
 * requester reads their own cases, an approver is eligible, and the emailed request goes out. Every
 * part is safe to run again: what exists is left alone and what is missing is added, so a run that
 * stopped half way, or an older database, is completed by the next.
 */
export async function seedDevelopment(
  service: Service,
  slug: string,
  name = "Example",
  /** Who outside people's emails come from, where space is short (wave 7, outside O1). */
  shortName?: string,
) {
  const { created, organizationId, systemActorId } = await createOrganizationCommand(service, {
    name,
    slug,
    project: "Purchasing",
    projectSlug: "purchasing",
    adminEmail: "admin@example.com",
    adminName: "Avery Admin",
    // The demo's agency is in New York: weekdays, skipping US federal holidays (owner, 22 October).
    timeZone: "America/New_York",
  });
  const caller = {
    session: { organizationId, actorId: systemActorId },
    actor: { id: systemActorId, kind: "system" as const, displayName: "System" },
    channel: "system" as const,
  };
  if (created && shortName)
    await service.execute("update-organization", caller, { name, short_name: shortName });
  const read = async <T>(operation: string, input: Record<string, unknown> = {}) =>
    ((await service.execute(operation, caller, { limit: 200, ...input })).body as { items: T[] })
      .items;
  const [project] = await read<{ id: string }>("list-projects");
  if (!project) throw new Error("The organization has no project to seed.");
  // The template first: it adds the Roles its Requirements are assigned to.
  await service.execute("enable-template", caller, {
    project_id: project.id,
    template: "purchase-request",
  });
  const roles = await read<{ id: string; name: string }>("list-roles");
  const members = await read<{ id: string; email: string }>("list-members");
  let invited = 0;
  let granted = 0;
  for (const [email, displayName, names] of realmUsers) {
    const grants = names.map((role) => {
      const found = roles.find((r) => r.name === role);
      if (!found) throw new Error(`The organization has no ${role} role.`);
      return { role_id: found.id, project_id: project.id };
    });
    const member = members.find((m) => m.email === email);
    if (!member) {
      await service.execute("invite-member", caller, { email, display_name: displayName, grants });
      invited += 1;
      granted += grants.length;
      continue;
    }
    const held = await read<{ role_id: string }>("list-role-grants", {
      member_id: member.id,
      project_id: project.id,
    });
    for (const grant of grants.filter((g) => !held.some((h) => h.role_id === g.role_id))) {
      await service.execute("grant-role", caller, { member_id: member.id, ...grant });
      granted += 1;
    }
  }
  return { created, organizationId, slug, invited, granted };
}

if (import.meta.main) {
  const profile = await loadProfile();
  requireDevProfile(profile);
  const { db, pool } = createDb(profile.databaseUrl);
  try {
    const slug = profile.defaultOrganizationSlug;
    if (!slug) throw new Error("Seeding needs OFRECORD_ORGANIZATION, the slug to seed.");
    const result = await seedDevelopment(serviceFor(profile, db), slug);
    console.log(
      result.created
        ? `seeded organization ${result.slug} (${result.organizationId}); sign in as admin@example.com with password "password"`
        : `organization ${result.slug} already exists (${result.organizationId}); ${result.invited} members added`,
    );
    console.log(`${result.granted} role grants added`);
  } finally {
    await pool.end();
  }
}
