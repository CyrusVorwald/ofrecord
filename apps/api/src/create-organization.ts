import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createDb } from "@ofrecord/db";
import { createService, type Service } from "@ofrecord/service";
import { loadProfile } from "./profile.ts";

/**
 * The first Organization of an install is created by its operator, not through the API: no session
 * exists before it (DECISIONS.md). The Admin is invited by email and becomes active on the first
 * sign-in that presents that email, so no identity provider subject needs to be known here. No
 * project is created unless `--project` names one: the Admin's first act is `create-project`.
 *
 *   node apps/api/src/create-organization.ts --name "Acme" --slug acme \
 *     --admin-email admin@acme.example --admin-name "Avery Admin" [--project Purchasing]
 */
export interface CreateOrganizationArgs {
  name: string;
  slug: string;
  project?: string;
  projectSlug?: string;
  adminEmail: string;
  adminName: string;
}

export async function createOrganizationCommand(
  service: Pick<Service, "createOrganization" | "findOrganization">,
  args: CreateOrganizationArgs,
) {
  const existing = await service.findOrganization(args.slug);
  if (existing) return { created: false as const, organizationId: existing.id };
  const created = await service.createOrganization({
    name: args.name,
    slug: args.slug,
    ...(args.project ? { project: { name: args.project, slug: args.projectSlug } } : {}),
    admin: { email: args.adminEmail, displayName: args.adminName },
  });
  return { created: true as const, ...created };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      name: { type: "string" },
      slug: { type: "string" },
      project: { type: "string" },
      "project-slug": { type: "string" },
      "admin-email": { type: "string" },
      "admin-name": { type: "string" },
    },
  });
  if (
    !values.name ||
    !values.slug ||
    !values["admin-email"] ||
    !values["admin-name"] ||
    (values["project-slug"] && !values.project)
  ) {
    console.error(
      "usage: create-organization --name <name> --slug <slug> [--project <name> [--project-slug <slug>]] --admin-email <email> --admin-name <name>",
    );
    process.exit(2);
  }
  const profile = await loadProfile();
  const { db, pool } = createDb(profile.databaseUrl);
  const service = createService({
    db,
    ports: profile.ports,
    clock: profile.ports.clock,
    defaults: profile.defaults,
    publicUrl: profile.publicUrl,
  });
  const result = await createOrganizationCommand(service, {
    name: values.name,
    slug: values.slug,
    ...(values.project ? { project: values.project } : {}),
    ...(values["project-slug"] ? { projectSlug: values["project-slug"] } : {}),
    adminEmail: values["admin-email"],
    adminName: values["admin-name"],
  });
  console.log(
    result.created
      ? `created organization ${values.slug} (${result.organizationId}); the admin signs in with ${values["admin-email"]}`
      : `organization ${values.slug} already exists (${result.organizationId})`,
  );
  await pool.end();
}
