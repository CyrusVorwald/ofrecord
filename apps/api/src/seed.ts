import { pathToFileURL } from "node:url";
import { createDb, type Db } from "@ofrecord/db";
import {
  createMember,
  createOrganization,
  createService,
  findMemberByEmail,
  findOrganization,
} from "@ofrecord/service";
import { loadProfile, type Profile } from "./profile.ts";

/**
 * The development Organization, matching the compose Keycloak realm (dev/keycloak): `example`,
 * with the realm users invited under the names the realm gives them, so each becomes a Member on
 * first sign-in, the purchase request template installed, and its Roles granted on the Purchasing
 * Project so an approver is eligible and the emailed request goes out. Every part is safe to run
 * again: what exists is left alone and what is missing is added, so a run that stopped half way,
 * or an older database, is completed by the next.
 */
export const realmUsers = [
  ["requester@example.com", "Riley Requester", ["Requester"]],
  ["reviewer@example.com", "Rowan Reviewer", ["Finance", "Legal"]],
  ["approver@example.com", "Ada Approver", ["Approver"]],
] as const;

export async function seedDevelopment(deps: { db: Db; profile: Profile }) {
  const { db, profile } = deps;
  const slug = profile.defaultOrganizationSlug ?? "example";
  const now = profile.ports.clock.now();
  const existing = await findOrganization(db, slug);
  const created = existing
    ? null
    : await createOrganization(db, {
        name: "Example",
        slug,
        project: { name: "Purchasing", slug: "purchasing" },
        admin: { email: "admin@example.com", displayName: "Avery Admin" },
        now,
      });
  const organizationId = created?.organizationId ?? (existing as { id: string }).id;
  const systemActorId =
    created?.systemActorId ?? (existing as { systemActorId: string }).systemActorId;
  const session = { organizationId, actorId: systemActorId };
  const service = createService({
    db,
    ports: profile.ports,
    clock: profile.ports.clock,
    defaults: profile.defaults,
    publicUrl: profile.publicUrl,
  });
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
  for (const [email, displayName, extra] of realmUsers) {
    const grants = ["Contributor", ...extra].map((name) => ({
      roleId: roleId(name),
      projectId: project.id,
    }));
    const member = await findMemberByEmail(db, session, email);
    if (member) {
      granted += await service.ensureRoleGrants(session, member.id, grants, now);
      continue;
    }
    await createMember(db, session, { email, displayName, grants, now });
    invited += 1;
    granted += grants.length;
  }
  return { created: created !== null, organizationId, slug, invited, granted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const profile = await loadProfile();
  const { db, pool } = createDb(profile.databaseUrl);
  try {
    const result = await seedDevelopment({ db, profile });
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
