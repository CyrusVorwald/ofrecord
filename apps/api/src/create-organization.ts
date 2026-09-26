import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createDb, type Db } from "@ofrecord/db";
import type { Clock } from "@ofrecord/ports";
import { createOrganization, findOrganization } from "@ofrecord/service";
import { loadProfile } from "./profile.ts";

/**
 * The first Organization of an install is created by its operator, not through the API: no session
 * exists before it (DECISIONS.md). The Admin is invited by email and becomes active on the first
 * sign-in that presents that email, so no identity provider subject needs to be known here.
 *
 *   node apps/api/src/create-organization.ts --name "Acme" --slug acme --project Purchasing \
 *     --admin-email admin@acme.example --admin-name "Avery Admin"
 */
export interface CreateOrganizationArgs {
  name: string;
  slug: string;
  project: string;
  projectSlug?: string;
  adminEmail: string;
  adminName: string;
}

/** A project name as a slug: lower-case words joined by dashes. */
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "project";

export async function createOrganizationCommand(
  deps: { db: Db; clock: Clock },
  args: CreateOrganizationArgs,
) {
  const existing = await findOrganization(deps.db, args.slug);
  if (existing) return { created: false as const, organizationId: existing.id };
  const created = await createOrganization(deps.db, {
    name: args.name,
    slug: args.slug,
    project: { name: args.project, slug: args.projectSlug ?? slugOf(args.project) },
    admin: { email: args.adminEmail, displayName: args.adminName },
    now: deps.clock.now(),
  });
  return { created: true as const, ...created };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      name: { type: "string" },
      slug: { type: "string" },
      project: { type: "string", default: "Default" },
      "project-slug": { type: "string" },
      "admin-email": { type: "string" },
      "admin-name": { type: "string" },
    },
  });
  if (!values.name || !values.slug || !values["admin-email"] || !values["admin-name"]) {
    console.error(
      "usage: create-organization --name <name> --slug <slug> [--project <name>] [--project-slug <slug>] --admin-email <email> --admin-name <name>",
    );
    process.exit(2);
  }
  const profile = await loadProfile();
  const { db, pool } = createDb(profile.databaseUrl);
  const result = await createOrganizationCommand(
    { db, clock: profile.ports.clock },
    {
      name: values.name,
      slug: values.slug,
      project: values.project ?? "Default",
      ...(values["project-slug"] ? { projectSlug: values["project-slug"] } : {}),
      adminEmail: values["admin-email"],
      adminName: values["admin-name"],
    },
  );
  console.log(
    result.created
      ? `created organization ${values.slug} (${result.organizationId}); the admin signs in with ${values["admin-email"]}`
      : `organization ${values.slug} already exists (${result.organizationId})`,
  );
  await pool.end();
}
