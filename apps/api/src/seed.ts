import { pathToFileURL } from "node:url";
import { createDb } from "@ofrecord/db";
import { createService, type Service } from "@ofrecord/service";
import { loadProfile } from "./profile.ts";

/**
 * The development Organization, matching the compose Keycloak realm (dev/keycloak): `example`,
 * with the realm users invited under the names the realm gives them, so each becomes a Member on
 * first sign-in, the purchase request template installed, and its Roles, and no others, granted on
 * the Purchasing Project, so the requester reads their own cases, an approver is eligible, and the
 * emailed request goes out. Every part is safe to run
 * again: what exists is left alone and what is missing is added, so a run that stopped half way,
 * or an older database, is completed by the next.
 */
export const realmUsers = [
  ["requester@example.com", "Riley Requester", ["Requester"]],
  ["reviewer@example.com", "Rowan Reviewer", ["Finance", "Legal"]],
  ["approver@example.com", "Ada Approver", ["Approver"]],
] as const;

export async function seedDevelopment(service: Service, slug = "example") {
  const existing = await service.findOrganization(slug);
  const created = existing
    ? null
    : await service.createOrganization({
        name: "Example",
        slug,
        project: { name: "Purchasing", slug: "purchasing" },
        admin: { email: "admin@example.com", displayName: "Avery Admin" },
      });
  const organizationId = created?.organizationId ?? (existing as { id: string }).id;
  const systemActorId =
    created?.systemActorId ?? (existing as { systemActorId: string }).systemActorId;
  const session = { organizationId, actorId: systemActorId };
  const caller = {
    session,
    actor: { id: systemActorId, kind: "system" as const, displayName: "System" },
    channel: "system",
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
  return { created: created !== null, organizationId, slug, invited, granted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const profile = await loadProfile();
  const { db, pool } = createDb(profile.databaseUrl);
  try {
    const service = createService({
      db,
      ports: profile.ports,
      clock: profile.ports.clock,
      defaults: profile.defaults,
      publicUrl: profile.publicUrl,
    });
    const result = await seedDevelopment(service, profile.defaultOrganizationSlug);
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
