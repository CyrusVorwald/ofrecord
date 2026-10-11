import { createDb } from "@ofrecord/db";
import type { Service } from "@ofrecord/service";
import { loadProfile, serviceFor } from "./profile.ts";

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
export async function seedDevelopment(service: Service, slug: string, name = "Example") {
  const existing = await service.findOrganization(slug);
  const { organizationId, systemActorId } = existing
    ? { organizationId: existing.id, systemActorId: existing.systemActorId }
    : await service.createOrganization({
        name,
        slug,
        project: { name: "Purchasing", slug: "purchasing" },
        admin: { email: "admin@example.com", displayName: "Avery Admin" },
      });
  const session = { organizationId, actorId: systemActorId };
  const caller = {
    session,
    actor: { id: systemActorId, kind: "system" as const, displayName: "System" },
    channel: "system" as const,
  };
  const projects = await service.execute("list-projects", caller, {});
  const project = (projects.body as { items: { id: string }[] }).items[0];
  if (!project) throw new Error("The organization has no project to seed.");
  // The template first: it adds the Roles its Requirements are assigned to.
  await service.execute("enable-template", caller, {
    project_id: project.id,
    template: "purchase-request",
  });
  const roles = await service.execute("list-roles", caller, {});
  const roleIds = new Map(
    (roles.body as { items: { id: string; name: string }[] }).items.map((r) => [r.name, r.id]),
  );
  const roleId = (name: string) => {
    const id = roleIds.get(name);
    if (!id) throw new Error(`The organization has no ${name} role.`);
    return id;
  };
  let invited = 0;
  let granted = 0;
  for (const [email, displayName, names] of realmUsers) {
    const grants = names.map((name) => ({
      roleId: roleId(name),
      projectId: project.id,
    }));
    const member = await service.findMemberByEmail(session, email);
    if (member) {
      granted += await service.ensureRoleGrants(session, member.id, grants);
      continue;
    }
    await service.createMember(session, { email, displayName, grants });
    invited += 1;
    granted += grants.length;
  }
  return { created: existing === null, organizationId, slug, invited, granted };
}

if (import.meta.main) {
  const profile = await loadProfile();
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
