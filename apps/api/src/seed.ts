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
 * with the four realm users invited so each becomes a Member on first sign-in, and the purchase
 * request template installed. Every step is safe to run again: what exists is left alone and what
 * is missing is added, so a run that stopped half way is completed by the next.
 */
export const realmUsers = [
  ["requester@example.com", "Riley Requester"],
  ["reviewer@example.com", "Rowan Reviewer"],
  ["approver@example.com", "Ada Approver"],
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
  });
  const caller = {
    session,
    actor: { id: systemActorId, kind: "system" as const, displayName: "System" },
    channel: "system",
  };
  const projects = await service.execute("list-projects", caller, {});
  const project = (projects.body as { items: { id: string }[] }).items[0];
  if (!project) throw new Error("The organization has no project to seed.");
  const roles = await service.execute("list-roles", caller, {});
  const contributor = (roles.body as { items: { id: string; name: string }[] }).items.find(
    (r) => r.name === "Contributor",
  );
  if (!contributor) throw new Error("The organization has no Contributor role.");
  let invited = 0;
  for (const [email, displayName] of realmUsers) {
    if (await findMemberByEmail(db, session, email)) continue;
    await createMember(db, session, {
      email,
      displayName,
      grants: [{ roleId: contributor.id, projectId: project.id }],
    });
    invited += 1;
  }
  await service.execute("enable-template", caller, {
    project_id: project.id,
    template: "purchase-request",
  });
  return { created: created !== null, organizationId, slug, invited };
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
  } finally {
    await pool.end();
  }
}
