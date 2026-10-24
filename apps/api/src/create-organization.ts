import { parseArgs } from "node:util";
import { createDb } from "@ofrecord/db";
import { calendarWords } from "@ofrecord/engine";
import { defaultCalendar } from "@ofrecord/schemas/working-calendar";
import type { Service } from "@ofrecord/service";
import { loadProfile, serviceFor } from "./profile.ts";

/**
 * The first Organization of an install is created by its operator, not through the API: no session
 * exists before it (DECISIONS.md). The Admin is invited by email and becomes active on the first
 * sign-in that presents that email, so no identity provider subject needs to be known here. No
 * project is created unless `--project` names one: the Admin's first act is `create-project`.
 * `--government` marks a government body at an assisted install, as an Admin at a .gov or .mil
 * address does by itself: its capture waits on legal holds (wave 6, slice F).
 *
 *   node apps/api/src/create-organization.ts --name "Acme" --slug acme \
 *     --admin-email admin@acme.example --admin-name "Avery Admin" [--project Purchasing] [--government]
 */
export interface CreateOrganizationArgs {
  name: string;
  slug: string;
  project?: string;
  projectSlug?: string;
  adminEmail: string;
  adminName: string;
  government?: boolean;
  /** The time zone its working calendar counts in (owner, 22 October); the machine's when absent. */
  timeZone?: string;
}

export async function createOrganizationCommand(
  service: Pick<Service, "createOrganization" | "findOrganization">,
  args: CreateOrganizationArgs,
) {
  const existing = await service.findOrganization(args.slug);
  if (existing)
    return {
      created: false as const,
      organizationId: existing.id,
      systemActorId: existing.systemActorId,
    };
  const timeZone = args.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const created = await service.createOrganization({
    name: args.name,
    slug: args.slug,
    ...(args.project ? { project: { name: args.project, slug: args.projectSlug } } : {}),
    admin: { email: args.adminEmail, displayName: args.adminName },
    ...(args.government ? { governmentEntity: true } : {}),
    timeZone,
  });
  return { created: true as const, ...created, calendar: defaultCalendar(timeZone) };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      name: { type: "string" },
      slug: { type: "string" },
      project: { type: "string" },
      "project-slug": { type: "string" },
      "admin-email": { type: "string" },
      "admin-name": { type: "string" },
      government: { type: "boolean" },
      "time-zone": { type: "string" },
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
      "usage: create-organization --name <name> --slug <slug> [--project <name> [--project-slug <slug>]] --admin-email <email> --admin-name <name> [--government] [--time-zone <IANA zone>]",
    );
    process.exit(2);
  }
  const profile = await loadProfile();
  const { db, pool } = createDb(profile.databaseUrl);
  try {
    const result = await createOrganizationCommand(serviceFor(profile, db), {
      name: values.name,
      slug: values.slug,
      ...(values.project ? { project: values.project } : {}),
      ...(values["project-slug"] ? { projectSlug: values["project-slug"] } : {}),
      adminEmail: values["admin-email"],
      adminName: values["admin-name"],
      ...(values.government ? { government: true } : {}),
      ...(values["time-zone"] ? { timeZone: values["time-zone"] } : {}),
    });
    if (!result.created)
      console.log(`organization ${values.slug} already exists (${result.organizationId})`);
    else {
      console.log(
        `created organization ${values.slug} (${result.organizationId}); the admin signs in with ${values["admin-email"]}`,
      );
      // The calendar it was made with, said, since a container's zone is UTC (review N9).
      const { calendar } = result;
      console.log(
        `deadlines count ${calendarWords({ timeZone: calendar.time_zone, workingDays: calendar.working_days, holidays: calendar.holidays })}; change it in Settings, Organization`,
      );
      if (!values["time-zone"] && calendar.time_zone === "UTC")
        console.warn(
          "no --time-zone was given and this machine's zone is UTC, so the calendar counts in UTC with no holidays; pass --time-zone <IANA zone> to make it count in the organization's own",
        );
    }
  } finally {
    await pool.end();
  }
}
