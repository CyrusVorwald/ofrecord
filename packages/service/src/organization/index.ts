import type { ActorRow, MemberRow, ProjectRow, RoleRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { idPage } from "../pagination.ts";
import { participantOperations } from "../participants.ts";
import { implement } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray, visibleProject } from "../sql.ts";
import { adminOperations, memberColumns, projectColumns, seenBy } from "./admin.ts";
import { auditWatchOperations, projectDetail } from "./audit-watch.ts";
import { calendarOf } from "./calendar.ts";
import { homeOf, homeOperations, ownHomeView } from "./home.ts";
import { joinOperations } from "./join.ts";
import { memberExportOperations } from "./members-export.ts";
import { metaOperations } from "./meta.ts";
import { microsoftTenantOperations } from "./microsoft-tenant.ts";
import { profileOperations } from "./profile.ts";
import { settingsOperations } from "./settings.ts";
import { signInOperations } from "./sign-in.ts";

/** Organization group (docs/api-surface.md, Organization). */
const whoami = implement(contracts.whoami, {
  scope: "organization",
  async handler(ctx) {
    const organization = await one<{
      id: string;
      name: string;
      short_name: string | null;
      slug: string;
    }>(
      ctx.tx,
      sql`SELECT id, name, short_name, slug FROM organizations WHERE id = ${ctx.session.organizationId}`,
    );
    if (!organization) throw notFound("That organization was not found.");
    const member = await one<{
      id: string;
      email: string;
      time_zone: string | null;
      time_zone_chosen: boolean;
      single_key_shortcuts: boolean;
      time_format: "24h" | "12h";
      theme: "system" | "light" | "dark";
    }>(
      ctx.tx,
      sql`SELECT id, email, time_zone, time_zone_chosen, single_key_shortcuts, time_format, theme FROM members WHERE actor_id = ${ctx.actor.id}`,
    );
    return {
      actor: { id: ctx.actor.id, kind: ctx.actor.kind, display_name: ctx.actor.displayName },
      organization: {
        ...organization,
        time_zone:
          (await calendarOf(ctx.tx, { organizationId: organization.id }))?.timeZone ?? null,
      },
      member: member ? { ...member, home_view: await ownHomeView(ctx) } : null,
      home: await homeOf(ctx),
      channel: ctx.channel,
      permissions: {
        organization: [...ctx.permissions.organization].sort(),
        projects: ctx.permissions.projects(),
      },
    };
  },
});

const listMembers = implement(contracts.listMembers, {
  scope: "organization",
  async handler(ctx, input) {
    const found = await idPage<z.input<typeof MemberRow>>(
      ctx.tx,
      input,
      contracts.listMembers.name,
      sql`${memberColumns(ctx.now)} FROM members m JOIN actors a ON a.id = m.actor_id`,
      sql`true`,
      sql`m.id`,
    );
    return { ...found, items: found.items.map((row) => seenBy(ctx, row)) };
  },
});

/**
 * The Actor directory: every Actor of the Organization, the System Actor included, so a client
 * names the bare Actor ids other reads carry. `ids` narrows it to those Actors.
 */
const listActors = implement(contracts.listActors, {
  scope: "organization",
  handler: (ctx, { ids, ...input }) =>
    idPage<z.input<typeof ActorRow>>(
      ctx.tx,
      input,
      contracts.listActors.name,
      sql`id, kind, display_name, disabled_at FROM actors`,
      ids ? sql`id = ANY(${uuidArray(ids)})` : sql`true`,
    ),
});

const listRoles = implement(contracts.listRoles, {
  scope: "organization",
  handler: (ctx, input) =>
    idPage<z.input<typeof RoleRow>>(
      ctx.tx,
      input,
      contracts.listRoles.name,
      sql`id, name, permissions, is_builtin, created_at FROM roles`,
    ),
});

const listProjects = implement(contracts.listProjects, {
  scope: "organization",
  handler: (ctx, input) =>
    idPage<z.input<typeof ProjectRow>>(
      ctx.tx,
      input,
      contracts.listProjects.name,
      sql`${projectColumns} FROM projects`,
      sql`${visibleProject} AND (${input.include_archived === true} OR archived_at IS NULL)`,
    ),
});

/**
 * How busy each project the caller sees is (wave 7, SA-10), each count under their row security: the
 * open cases they read, the processes not archived, and the members holding a role in the project.
 */
const listProjectCounts = implement(contracts.listProjectCounts, {
  scope: "organization",
  async handler(ctx) {
    const items = await rows<{
      project_id: string;
      open_cases: number;
      processes: number;
      people: number;
    }>(
      ctx.tx,
      sql`SELECT p.id AS project_id,
            (SELECT count(*)::int FROM cases c WHERE c.project_id = p.id AND c.final_state IS NULL) AS open_cases,
            (SELECT count(*)::int FROM processes r WHERE r.project_id = p.id AND r.archived_at IS NULL) AS processes,
            (SELECT count(DISTINCT g.member_id)::int FROM role_grants g JOIN members m ON m.id = g.member_id
              WHERE g.project_id = p.id AND g.revoked_at IS NULL AND m.status <> 'removed') AS people
          FROM projects p WHERE ${visibleProject}
          ORDER BY p.id`,
    );
    return { items };
  },
});

const getProject = implement(contracts.getProject, {
  scope: "project",
  handler: (ctx, input) => projectDetail(ctx.tx, input.project_id),
});

export const organizationOperations = [
  whoami,
  ...homeOperations,
  ...profileOperations,
  ...joinOperations,
  listMembers,
  listActors,
  listRoles,
  listProjects,
  listProjectCounts,
  getProject,
  ...adminOperations,
  ...memberExportOperations,
  ...participantOperations,
  ...settingsOperations,
  ...microsoftTenantOperations,
  ...auditWatchOperations,
  ...signInOperations,
  ...metaOperations,
];
